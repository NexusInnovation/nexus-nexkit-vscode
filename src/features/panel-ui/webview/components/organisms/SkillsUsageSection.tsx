import { useSkillsUsage } from "../../hooks/useSkillsUsage";

const ms = (value?: number): string => (value === undefined ? "Unknown" : `${Math.round(value)} ms`);

export function SkillsUsageSection() {
  const { snapshot, query, loading, error, refresh, applyFilters } = useSkillsUsage();
  return (
    <section class="skills-usage" aria-label="Skills usage" aria-busy={loading}>
      <h2>Skills usage</h2>
      <p>Local history for this OS user, across projects, windows and profiles. Refresh imports a read-only snapshot.</p>
      <form class="skills-filters" onSubmit={applyFilters}>
        <label>
          From (UTC)
          <input type="date" name="from" defaultValue={query.from} />
        </label>
        <label>
          To (UTC)
          <input type="date" name="to" defaultValue={query.to} />
        </label>
        <label>
          Project / folder
          <input name="project" defaultValue={query.project} placeholder="All projects" />
        </label>
        <label>
          Pull request
          <input name="pullRequest" defaultValue={query.pullRequest} placeholder="Explicit association only" />
        </label>
        <label>
          Commit (initial HEAD)
          <input name="commit" defaultValue={query.commit} placeholder="Session context, not produced commit" />
        </label>
        <label>
          Source
          <select name="source" defaultValue={query.source ?? ""}>
            <option value="">All sources</option>
            <option value="cli">Copilot CLI</option>
            <option value="vscode">VS Code</option>
            <option value="unknown">Unknown interface</option>
          </select>
        </label>
        <button type="submit" disabled={loading}>
          Apply filters
        </button>
        <button type="button" disabled={loading} onClick={() => refresh()}>
          Refresh
        </button>
      </form>
      {loading && <p role="status">Reading local history…</p>}
      {error && <p role="alert">{error}</p>}
      <details class="skills-coverage">
        <summary>Coverage and interpretation</summary>
        <ul>
          <li>
            Counted: native skill events and skill tools (Copilot CLI); in VS Code, SKILL.md prompt attachments, skill tools and
            reads marked as skill loads. Ordinary file reads and other prompt attachments are not invocations.
          </li>
          <li>
            In VS Code, every trace of one skill within one request counts as a single load. Formats and agent versions vary;
            absence is not proof of no usage.
          </li>
          <li>
            Duration is the measured tool load interval, not time executing instructions or hook elapsed time. Unmeasured duration
            remains unknown.
          </li>
          <li>
            Explicit / implicit derives only from recorded triggers. Context-load is implicit. In VS Code, a typed /skill is
            explicit; a skill chosen by the agent is implicit.
          </li>
          <li>
            Native/tool duplicates require matching call IDs or parent event links. Uncorrelated records stay distinct. When no
            client timeline exists, source uses the declared or last-known session interface.
          </li>
          <li>
            PR associations must be structured. Commit is initial session HEAD, never a commit produced by a skill. Missing dates
            are unknown and excluded by date filters.
          </li>
          <li>
            Stable, Insiders, profiles and empty-window histories are discovered locally. Custom roots can be added in Nexkit
            settings. Remote extension hosts are unsupported.
          </li>
          <li>
            Nothing is uploaded or written to source histories; conversations are not retained. Refresh is manual; history deleted
            by Copilot cannot be recovered.
          </li>
        </ul>
      </details>
      {snapshot && (
        <>
          <p role="status">
            {snapshot.total} invocation(s) · {snapshot.statistics.length} distinct skill(s) · {snapshot.scannedFiles} file(s)
            imported
          </p>
          {snapshot.issues.length > 0 && (
            <div role="alert">
              <strong>Partial coverage</strong>
              <ul>
                {snapshot.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            </div>
          )}
          <h3>Frequency and duration</h3>
          <div class="skills-table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Skill</th>
                  <th>Loads</th>
                  <th>Failed</th>
                  <th>Explicit / implicit / unknown</th>
                  <th>Mean load time</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.statistics.map((s) => (
                  <tr key={s.skill}>
                    <th scope="row">{s.skill}</th>
                    <td>{s.count}</td>
                    <td>{s.failed}</td>
                    <td>
                      {s.explicit} / {s.implicit} / {s.unknown}
                    </td>
                    <td>
                      {ms(s.averageDurationMs)} ({s.measured} measured)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>Usage log</h3>
          {!snapshot.total && <p>No recorded skill invocations match these filters. See coverage notes above.</p>}
          <ol class="skills-log">
            {snapshot.entries.map((entry) => (
              <li key={entry.id}>
                <strong>{entry.skill}</strong> · {entry.status} · {entry.invocation}
                <div>
                  {entry.timestamp === undefined ? "Unknown date" : new Date(entry.timestamp).toLocaleString()} ·{" "}
                  {ms(entry.durationMs)}
                </div>
                <div>
                  {entry.source === "unknown" ? "Unknown interface" : entry.source} · {entry.evidence}
                  {entry.trigger ? ` · ${entry.trigger}` : ""}
                </div>
                <div>
                  Project: {entry.project ?? "Unknown"} · Folder: {entry.folder ?? "Unknown"}
                </div>
                <div>
                  PR: {entry.pullRequest ?? "Unknown"} · Initial HEAD: {entry.headCommit ?? "Unknown"}
                </div>
              </li>
            ))}
          </ol>
          <nav class="skills-pagination" aria-label="Usage log pages">
            <button disabled={loading || snapshot.page <= 1} onClick={() => refresh({ ...query, page: snapshot.page - 1 })}>
              Previous
            </button>
            <span>
              Page {snapshot.page} / {Math.max(1, Math.ceil(snapshot.total / snapshot.pageSize))}
            </span>
            <button
              disabled={loading || snapshot.page * snapshot.pageSize >= snapshot.total}
              onClick={() => refresh({ ...query, page: snapshot.page + 1 })}
            >
              Next
            </button>
          </nav>
        </>
      )}
    </section>
  );
}
