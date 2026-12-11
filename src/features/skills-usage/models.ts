export type SkillSource = "cli" | "vscode" | "unknown";
export type SkillInvocation = "explicit" | "implicit" | "unknown";

export interface SkillUsage {
  id: string;
  sessionId: string;
  skill: string;
  source: SkillSource;
  evidence: "skill.invoked" | "skill tool" | "skill attachment" | "skill read";
  invocation: SkillInvocation;
  trigger?: string;
  timestamp?: number;
  durationMs?: number;
  status: "succeeded" | "failed" | "unknown";
  project?: string;
  folder?: string;
  pullRequest?: string;
  /** Initial session context, never a claim that the skill produced a commit. */
  headCommit?: string;
}

export interface SkillUsageQuery {
  from?: string;
  to?: string;
  project?: string;
  pullRequest?: string;
  commit?: string;
  source?: SkillSource | "";
  page?: number;
}

export interface SkillStatistic {
  skill: string;
  count: number;
  failed: number;
  measured: number;
  averageDurationMs?: number;
  explicit: number;
  implicit: number;
  unknown: number;
}

export interface SkillUsageSnapshot {
  entries: SkillUsage[];
  statistics: SkillStatistic[];
  total: number;
  page: number;
  pageSize: number;
  scannedFiles: number;
  issues: string[];
}
