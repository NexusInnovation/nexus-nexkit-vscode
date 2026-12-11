import { useSkillsLive } from "../../hooks/useSkillsLive";
import { sessionLabel } from "../../utils/skillsLiveState";

const time = (value?: number): string =>
  value === undefined
    ? "--:--:--"
    : new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
const lastSegment = (folder?: string): string | undefined =>
  folder
    ?.split(/[\\/]/)
    .filter((segment) => segment)
    .pop();

export function SkillsLiveSection() {
  const { sessions, issues, visible, sessionId, setSessionId } = useSkillsLive();
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  return (
    <section class="skills-usage skills-live" aria-label="Live skills">
      <p>
        Skills loaded in active Copilot CLI and VS Code sessions (written in the last 30 minutes), updated at most once per
        second.
      </p>
      <p class="skills-live-note">VS Code: may lag behind (Copilot Chat writes its history in batches).</p>
      <label class="skills-live-filter">
        Session
        <select value={sessionId} onChange={(event) => setSessionId((event.currentTarget as HTMLSelectElement).value)}>
          <option value="">All active sessions</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {sessionLabel(s)}
              {s.active ? "" : " (inactive)"}
            </option>
          ))}
        </select>
      </label>
      {issues.length > 0 && (
        <div role="alert">
          <ul>
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </div>
      )}
      {visible.length === 0 ? (
        <p>{sessionId ? "No skill loaded in this session yet." : "No skill loaded in active sessions in the last 30 minutes."}</p>
      ) : (
        <ol class="skills-live-feed" aria-live="polite">
          {visible.map((entry) => {
            const session = sessionsById.get(entry.sessionId);
            const source = session?.source ?? entry.source;
            return (
              <li key={entry.id}>
                <span class="skills-live-time">{time(entry.timestamp)}</span>
                <strong>{entry.skill}</strong>
                <span class={`skills-badge skills-badge-${entry.invocation}`}>{entry.invocation}</span>
                <span>
                  {source === "cli" ? "CLI" : source === "vscode" ? "VS Code" : "Unknown interface"} ·{" "}
                  {session?.folder ?? lastSegment(entry.folder) ?? "no folder"}
                </span>
                {entry.status === "failed" && <span class="skills-live-failed">✕ failed</span>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
