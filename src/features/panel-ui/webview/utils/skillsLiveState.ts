import type { AppState } from "../types/appState";
import type { ExtensionMessage } from "../../types/webviewMessages";
import type { SkillUsage } from "../../../skills-usage/models";
import type { LiveSession } from "../../../skills-usage/liveFeed";

export const LIVE_FEED_LIMIT = 500;

type LiveMessage = Extract<ExtensionMessage, { command: "skillsLiveUpdate" }>;

const newestFirst = (a: SkillUsage, b: SkillUsage): number =>
  (b.timestamp ?? -1) - (a.timestamp ?? -1) || a.id.localeCompare(b.id);

/** Merges a live update into the feed: reset replaces it, updates replace by id, additions are not duplicated. */
export function applySkillsLiveMessage(state: AppState, message: LiveMessage): AppState {
  const entries = new Map<string, SkillUsage>(message.reset ? [] : state.skillsLive.entries.map((e) => [e.id, e]));
  for (const entry of message.added) {
    if (!entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  }
  for (const entry of message.updated) {
    if (entries.has(entry.id)) {
      entries.set(entry.id, entry);
    }
  }
  return {
    ...state,
    skillsLive: {
      entries: [...entries.values()].sort(newestFirst).slice(0, LIVE_FEED_LIMIT),
      sessions: message.sessions,
      issues: message.issues,
    },
  };
}

/** "" shows the entries of active sessions only; a session id shows all entries of that session. */
export function filterLiveEntries(entries: SkillUsage[], sessions: LiveSession[], sessionId: string): SkillUsage[] {
  if (sessionId) {
    return entries.filter((e) => e.sessionId === sessionId);
  }
  const active = new Set(sessions.filter((s) => s.active).map((s) => s.id));
  return entries.filter((e) => active.has(e.sessionId));
}

const clock = (time: number): string => {
  const date = new Date(time);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

export function sessionLabel(session: LiveSession): string {
  if (session.title) {
    return session.title;
  }
  return `${session.source === "cli" ? "CLI" : "VS Code"} · ${session.folder ?? "no folder"} · ${clock(
    session.startedAt ?? session.lastActivity
  )}`;
}
