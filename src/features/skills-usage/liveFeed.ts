import { SkillSource, SkillUsage } from "./models";
import { ParsedUsage } from "./parsers";
import { pathKey } from "./sessionFiles";

export const ACTIVE_WINDOW_MS = 30 * 60 * 1000;
export const TITLE_MAX_LENGTH = 80;

export interface LiveSession {
  id: string;
  source: SkillSource;
  folder?: string;
  title?: string;
  startedAt?: number;
  lastActivity: number;
  active: boolean;
}

export interface LiveDelta {
  added: SkillUsage[];
  updated: SkillUsage[];
}

interface SessionState {
  id: string;
  source: SkillSource;
  folder?: string;
  title?: string;
  startedAt?: number;
  lastActivity: number;
  files: Set<string>;
}

const lastSegment = (folder?: string): string | undefined =>
  folder
    ?.split(/[\\/]/)
    .filter((segment) => segment)
    .pop();

const mergeSource = (current: SkillSource, incoming: SkillSource): SkillSource => {
  if (incoming === "unknown") {
    return current;
  }
  if (current === "unknown") {
    return incoming;
  }
  return current === incoming ? current : "unknown";
};

const mergeEntry = (
  known: SkillUsage,
  incoming: SkillUsage,
  incomingFreshness: number,
  knownFreshness: number | undefined
): SkillUsage => {
  const incomingIsFresher = knownFreshness === undefined || incomingFreshness >= knownFreshness;
  const status =
    known.status === "unknown"
      ? incoming.status
      : incoming.status === "unknown"
        ? known.status
        : incomingIsFresher
          ? incoming.status
          : known.status;
  const invocation =
    known.invocation === "unknown"
      ? incoming.invocation
      : incoming.invocation === "unknown"
        ? known.invocation
        : incomingIsFresher
          ? incoming.invocation
          : known.invocation;

  return {
    ...known,
    ...incoming,
    status,
    invocation,
    source: mergeSource(known.source, incoming.source),
    timestamp:
      known.timestamp === undefined
        ? incoming.timestamp
        : incoming.timestamp === undefined
          ? known.timestamp
          : Math.max(known.timestamp, incoming.timestamp),
    durationMs: incomingIsFresher && incoming.durationMs !== undefined ? incoming.durationMs : known.durationMs,
    project: known.project ?? incoming.project,
    folder: known.folder ?? incoming.folder,
    pullRequest: known.pullRequest ?? incoming.pullRequest,
    headCommit: known.headCommit ?? incoming.headCommit,
  };
};

/** In-memory live feed: entries by id across all files, and sessions by id across copies of the same session. */
export class LiveFeed {
  private readonly _entries = new Map<string, SkillUsage>();
  private readonly _entryFreshness = new Map<string, number>();
  private readonly _fileSessions = new Map<string, string>();
  private readonly _sessions = new Map<string, SessionState>();

  public applyFile(
    file: string,
    parsed: ParsedUsage,
    info: { source: SkillSource; folder?: string; mtimeMs: number }
  ): LiveDelta {
    const previousSession = this._fileSessions.get(file);
    if (previousSession && previousSession !== parsed.session.id) {
      this.removeFile(file);
    }
    this._fileSessions.set(file, parsed.session.id);
    const session = this._sessions.get(parsed.session.id) ?? {
      id: parsed.session.id,
      source: info.source,
      lastActivity: info.mtimeMs,
      files: new Set<string>(),
    };
    session.files.add(file);
    session.lastActivity = Math.max(session.lastActivity, info.mtimeMs);
    session.folder = lastSegment(info.folder) ?? session.folder;
    session.title = parsed.session.title?.slice(0, TITLE_MAX_LENGTH) ?? session.title;
    session.startedAt = parsed.session.startedAt ?? session.startedAt;

    for (const entry of parsed.entries) {
      session.source = mergeSource(session.source, entry.source);
    }
    session.source = mergeSource(session.source, info.source);
    this._sessions.set(session.id, session);

    const delta: LiveDelta = { added: [], updated: [] };
    for (const entry of parsed.entries) {
      const known = this._entries.get(entry.id);
      if (!known) {
        delta.added.push(entry);
        this._entries.set(entry.id, entry);
        this._entryFreshness.set(entry.id, info.mtimeMs);
        continue;
      }

      const merged = mergeEntry(known, entry, info.mtimeMs, this._entryFreshness.get(entry.id));
      this._entryFreshness.set(entry.id, Math.max(this._entryFreshness.get(entry.id) ?? 0, info.mtimeMs));
      if (
        known.status !== merged.status ||
        known.invocation !== merged.invocation ||
        known.durationMs !== merged.durationMs ||
        known.source !== merged.source ||
        known.timestamp !== merged.timestamp
      ) {
        delta.updated.push(merged);
      }
      this._entries.set(entry.id, merged);
    }
    return delta;
  }

  /** Stops tracking a deleted file; its session becomes inactive once no copy remains, its entries stay. */
  public removeFile(file: string): void {
    const sessionId = this._fileSessions.get(file);
    this._fileSessions.delete(file);
    if (sessionId) {
      this._sessions.get(sessionId)?.files.delete(file);
    }
  }

  public isTracked(file: string): boolean {
    return this._fileSessions.has(file);
  }

  public reconcileFiles(files: Iterable<string>): void {
    const tracked = new Set([...files].map((file) => pathKey(file)));
    for (const file of [...this._fileSessions.keys()]) {
      if (!tracked.has(pathKey(file))) {
        this.removeFile(file);
      }
    }
  }

  public sessions(now: number): LiveSession[] {
    return [...this._sessions.values()]
      .map(({ files, ...session }) => ({
        ...session,
        active: files.size > 0 && now - session.lastActivity <= ACTIVE_WINDOW_MS,
      }))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.lastActivity - a.lastActivity);
  }

  public entries(): SkillUsage[] {
    return [...this._entries.values()];
  }
}
