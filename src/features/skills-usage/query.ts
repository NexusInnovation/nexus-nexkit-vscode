import { SkillStatistic, SkillUsage, SkillUsageQuery, SkillUsageSnapshot } from "./models";

export function querySkillUsage(
  entries: SkillUsage[],
  query: SkillUsageQuery
): Pick<SkillUsageSnapshot, "entries" | "statistics" | "total" | "page" | "pageSize"> {
  const date = (value: unknown, end: boolean): number | undefined => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return undefined;
    }
    const result = Date.parse(`${value}T${end ? "23:59:59.999" : "00:00:00.000"}Z`);
    return Number.isFinite(result) ? result : undefined;
  };
  const from = date(query.from, false);
  const to = date(query.to, true);
  const includes = (value: string | undefined, filter: unknown): boolean =>
    typeof filter !== "string" || !filter.trim() || !!value?.toLowerCase().includes(filter.trim().toLowerCase());
  const filtered = [...new Map(entries.map((e) => [e.id, e])).values()]
    .filter(
      (e) =>
        (from === undefined || (e.timestamp !== undefined && e.timestamp >= from)) &&
        (to === undefined || (e.timestamp !== undefined && e.timestamp <= to)) &&
        (!query.source || e.source === query.source) &&
        includes(`${e.project ?? ""}\n${e.folder ?? ""}`, query.project) &&
        includes(e.pullRequest, query.pullRequest) &&
        includes(e.headCommit, query.commit)
    )
    .sort((a, b) => (b.timestamp ?? -1) - (a.timestamp ?? -1) || a.id.localeCompare(b.id));
  const stats = new Map<string, SkillStatistic & { totalMs: number }>();
  for (const entry of filtered) {
    const stat = stats.get(entry.skill) ?? {
      skill: entry.skill,
      count: 0,
      failed: 0,
      measured: 0,
      explicit: 0,
      implicit: 0,
      unknown: 0,
      totalMs: 0,
    };
    stat.count++;
    stat[entry.invocation]++;
    if (entry.status === "failed") {
      stat.failed++;
    }
    if (entry.durationMs !== undefined) {
      stat.measured++;
      stat.totalMs += entry.durationMs;
    }
    stats.set(entry.skill, stat);
  }
  const statistics = [...stats.values()]
    .map(({ totalMs, ...stat }) => ({
      ...stat,
      averageDurationMs: stat.measured ? totalMs / stat.measured : undefined,
    }))
    .sort((a, b) => b.count - a.count || a.skill.localeCompare(b.skill));
  const pageSize = 25;
  const requested = typeof query.page === "number" && Number.isFinite(query.page) ? Math.floor(query.page) : 1;
  const page = Math.max(1, Math.min(requested, Math.max(1, Math.ceil(filtered.length / pageSize))));
  return { entries: filtered.slice((page - 1) * pageSize, page * pageSize), statistics, total: filtered.length, page, pageSize };
}
