import { SkillUsage } from "./models";
import { ParsedUsage } from "./parsers";

export const ACTIVE_WINDOW_MS = 30 * 60 * 1000;
export const TITLE_MAX_LENGTH = 80;

export interface LiveSession {
  id: string;
  source: "cli" | "vscode";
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
  source: "cli" | "vscode";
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

/** In-memory live feed: entries by id across all files, and sessions by id across copies of the same session. */
export class LiveFeed {
  private readonly _entries = new Map<string, SkillUsage>();
  private readonly _fileSessions = new Map<string, string>();
  private readonly _sessions = new Map<string, SessionState>();

  public applyFile(
    file: string,
    parsed: ParsedUsage,
    info: { source: "cli" | "vscode"; folder?: string; mtimeMs: number }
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
    this._sessions.set(session.id, session);

    const delta: LiveDelta = { added: [], updated: [] };
    for (const entry of parsed.entries) {
      const known = this._entries.get(entry.id);
      if (!known) {
        delta.added.push(entry);
      } else if (
        known.status !== entry.status ||
        known.invocation !== entry.invocation ||
        known.durationMs !== entry.durationMs
      ) {
        delta.updated.push(entry);
      } else {
        continue;
      }
      this._entries.set(entry.id, entry);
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
