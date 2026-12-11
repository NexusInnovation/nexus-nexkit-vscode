import { promises as fs } from "fs";
import { parse as parseYaml } from "yaml";
import { ACTIVE_WINDOW_MS, LiveDelta, LiveFeed, LiveSession } from "./liveFeed";
import { SkillUsage } from "./models";
import { PassScheduler } from "./passScheduler";
import {
  MAX_FILE_BYTES,
  METADATA_BYTES,
  REMOTE_HOST_ISSUE,
  SessionCandidate,
  SkillsUsageRoots,
  WatchTarget,
  candidateFromPath,
  discoverSessionFiles,
  parseSessionFile,
  pathKey,
  readBounded,
} from "./sessionFiles";

type Disposable = { dispose(): void };

/** Structural subset of vscode.FileSystemWatcher, so tests can drive the service without VS Code watchers. */
export interface FileWatcherLike {
  onDidCreate(listener: (uri: { fsPath: string }) => void): Disposable;
  onDidChange(listener: (uri: { fsPath: string }) => void): Disposable;
  onDidDelete(listener: (uri: { fsPath: string }) => void): Disposable;
  dispose(): void;
}

export type WatcherFactory = (target: WatchTarget) => FileWatcherLike;

export interface SkillsLiveUpdate {
  reset: boolean;
  added: SkillUsage[];
  updated: SkillUsage[];
  sessions: LiveSession[];
  issues: string[];
}

const OVERSIZED_ISSUE = "A session log is larger than 16 MiB and is not followed.";
const READ_ISSUE = "Some session files could not be read; they will be retried on their next change.";

const fileKey = pathKey;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * Follows skill loads in active Copilot sessions while the live view is visible.
 * Watchers only mark files dirty; a scheduler re-reads them at most once per interval and emits one update per pass.
 * Logs carry counts only: never paths, titles or session content.
 */
export class SkillsLiveService {
  private readonly _feed = new LiveFeed();
  private readonly _listeners = new Set<(update: SkillsLiveUpdate) => void>();
  private readonly _candidates = new Map<string, SessionCandidate>();
  private readonly _dirty = new Map<string, { file: string; deleted: boolean }>();
  private readonly _issues = new Set<string>();
  private _disposables: Disposable[] = [];
  private _targets: WatchTarget[] = [];
  private _scheduler?: PassScheduler;
  private _expiryTimer?: NodeJS.Timeout;
  private _started = false;
  private _ready = false;
  private _generation = 0;

  constructor(
    private readonly _roots: () => SkillsUsageRoots,
    private readonly _logging: { warn(message: string): void },
    private readonly _createWatcher: WatcherFactory,
    private readonly _now: () => number = Date.now,
    private readonly _intervalMs = 1000
  ) {}

  public onDidUpdate(listener: (update: SkillsLiveUpdate) => void): Disposable {
    this._listeners.add(listener);
    return { dispose: () => this._listeners.delete(listener) };
  }

  /** Starts watching (idempotent). Always ends with one reset update carrying the whole known feed. */
  public async start(): Promise<void> {
    if (this._started) {
      if (this._ready) {
        this.emit(true, { added: this._feed.entries(), updated: [] });
      }
      return;
    }
    this._started = true;
    const generation = ++this._generation;
    const roots = this._roots();
    if (roots.remote) {
      this._issues.add(REMOTE_HOST_ISSUE);
      this._feed.reconcileFiles([]);
      this._ready = true;
      this.emit(true, { added: this._feed.entries(), updated: [] });
      return;
    }
    const { candidates, watchTargets } = await discoverSessionFiles(roots, (message) => this.issue(message));
    if (generation !== this._generation) {
      return;
    }
    this._targets = watchTargets;
    this._feed.reconcileFiles(candidates.map((candidate) => candidate.file));
    this._scheduler = new PassScheduler(() => this.pass(generation), this._intervalMs);
    this._disposables.push(this._scheduler);
    for (const target of watchTargets) {
      const watcher = this._createWatcher(target);
      this._disposables.push(
        watcher,
        watcher.onDidCreate((uri) => this.markDirty(uri.fsPath, false)),
        watcher.onDidChange((uri) => this.markDirty(uri.fsPath, false)),
        watcher.onDidDelete((uri) => this.markDirty(uri.fsPath, true))
      );
    }
    const since = this._now() - ACTIVE_WINDOW_MS;
    for (const candidate of candidates) {
      this._candidates.set(fileKey(candidate.file), candidate);
    }
    // Iterate the deduplicated map: the same file may be discovered under two spellings.
    for (const candidate of [...this._candidates.values()]) {
      if (generation !== this._generation) {
        return;
      }
      try {
        if ((await fs.stat(candidate.file)).mtimeMs >= since) {
          await this.read(candidate, generation);
        }
      } catch {
        // Missing or unreadable files are not active sessions.
      }
    }
    if (generation !== this._generation) {
      return;
    }
    this._ready = true;
    this.emit(true, { added: this._feed.entries(), updated: [] });
    if (this._dirty.size) {
      this._scheduler.request();
    }
  }

  /** Releases watchers and the scheduler; the feed stays in memory until the window reloads. */
  public stop(): void {
    this._started = false;
    this._ready = false;
    this._generation++;
    for (const disposable of this._disposables) {
      disposable.dispose();
    }
    this._disposables = [];
    this._scheduler = undefined;
    this.clearExpiryTimer();
    this._candidates.clear();
    this._dirty.clear();
  }

  /** Re-discovers roots (e.g. after a settings change) when the view is open. */
  public async refreshRoots(): Promise<void> {
    if (this._started) {
      this.stop();
      await this.start();
    }
  }

  public dispose(): void {
    this.stop();
    this._listeners.clear();
  }

  private markDirty(file: string, deleted: boolean): void {
    this._dirty.set(fileKey(file), { file, deleted });
    if (this._ready) {
      this._scheduler?.request();
    }
  }

  private async pass(generation: number): Promise<void> {
    const batch = [...this._dirty.entries()];
    this._dirty.clear();
    const delta: LiveDelta = { added: [], updated: [] };
    for (const [key, { file, deleted }] of batch) {
      if (generation !== this._generation) {
        return;
      }
      if (deleted) {
        const known = this._candidates.get(key);
        this._feed.removeFile(known?.file ?? file);
        continue;
      }
      let candidate = this._candidates.get(key);
      if (!candidate) {
        candidate = await candidateFromPath(file, this._targets);
        if (generation !== this._generation || !candidate) {
          continue;
        }
        this._candidates.set(key, candidate);
      }
      const changes = await this.read(candidate, generation);
      delta.added.push(...changes.added);
      delta.updated.push(...changes.updated);
    }
    if (generation === this._generation) {
      this.emit(false, delta);
    }
  }

  private async read(candidate: SessionCandidate, generation: number): Promise<LiveDelta> {
    const none: LiveDelta = { added: [], updated: [] };
    if (generation !== this._generation) {
      return none;
    }
    let mtimeMs: number;
    try {
      const stat = await fs.stat(candidate.file);
      if (stat.size > MAX_FILE_BYTES) {
        this.issue(OVERSIZED_ISSUE);
        return none;
      }
      mtimeMs = stat.mtimeMs;
    } catch (error) {
      if (generation === this._generation && (error as NodeJS.ErrnoException).code === "ENOENT") {
        this._feed.removeFile(candidate.file);
      } else {
        this.issue(READ_ISSUE);
      }
      return none;
    }
    try {
      const input = await readBounded(candidate.file, MAX_FILE_BYTES);
      if (input === undefined) {
        return none;
      }
      let metadata: unknown;
      if (candidate.metadata) {
        try {
          const yaml = await readBounded(candidate.metadata, METADATA_BYTES);
          metadata = yaml ? parseYaml(yaml, { maxAliasCount: 0 }) : undefined;
        } catch {
          metadata = undefined;
        }
      }
      if (generation !== this._generation) {
        return none;
      }
      const parsed = parseSessionFile(candidate, input, metadata);
      const cwd = object(metadata).cwd;
      return this._feed.applyFile(candidate.file, parsed, {
        source: candidate.kind === "vscode" ? "vscode" : "unknown",
        folder:
          candidate.folder ??
          candidate.project ??
          (typeof cwd === "string" ? cwd : undefined) ??
          parsed.entries.find((e) => e.folder)?.folder,
        mtimeMs,
      });
    } catch {
      this.issue(READ_ISSUE);
      return none;
    }
  }

  private issue(message: string): void {
    if (!this._issues.has(message)) {
      this._issues.add(message);
      this._logging.warn(`Live skills monitor has ${this._issues.size} coverage warning(s). No source content is logged.`);
    }
  }

  private clearExpiryTimer(): void {
    if (this._expiryTimer) {
      clearTimeout(this._expiryTimer);
      this._expiryTimer = undefined;
    }
  }

  private scheduleExpiry(sessions: LiveSession[]): void {
    this.clearExpiryTimer();
    if (!this._started) {
      return;
    }
    const now = this._now();
    const activeSessions = sessions.filter((session) => session.active);
    if (!activeSessions.length) {
      return;
    }
    const nextExpiry = Math.min(...activeSessions.map((session) => session.lastActivity + ACTIVE_WINDOW_MS));
    const wait = Math.max(1, nextExpiry - now + 1);
    const generation = this._generation;
    this._expiryTimer = setTimeout(() => {
      if (this._started && generation === this._generation) {
        this.emit(false, { added: [], updated: [] });
      }
    }, wait);
  }

  private emit(reset: boolean, delta: LiveDelta): void {
    const update: SkillsLiveUpdate = {
      reset,
      added: delta.added,
      updated: delta.updated,
      sessions: this._feed.sessions(this._now()),
      issues: [...this._issues],
    };
    for (const listener of this._listeners) {
      try {
        listener(update);
      } catch {
        // A failing listener must not stop the others.
      }
    }
    this.scheduleExpiry(update.sessions);
  }
}
