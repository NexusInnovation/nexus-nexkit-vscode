import { promises as fs } from "fs";
import { parse as parseYaml } from "yaml";
import { SkillUsage, SkillUsageQuery, SkillUsageSnapshot } from "./models";
import { querySkillUsage } from "./query";
import {
  MAX_FILE_BYTES,
  SkillsUsageRoots,
  createMetadataReader,
  discoverSessionFiles,
  parseSessionFile,
  readBounded,
} from "./sessionFiles";

export { SkillsUsageRoots, defaultSkillsRoots } from "./sessionFiles";

const MAX_SCAN_BYTES = 128 * 1024 * 1024;

/** On-demand, read-only snapshots need no shared database, collector lease or cross-window writes. */
export class SkillsUsageService {
  private _pending?: Promise<
    Omit<SkillUsageSnapshot, "entries" | "statistics" | "total" | "page" | "pageSize"> & { entries: SkillUsage[] }
  >;

  constructor(
    private readonly _roots: () => SkillsUsageRoots,
    private readonly _logging: { warn(message: string): void }
  ) {}

  public async query(query: SkillUsageQuery = {}): Promise<SkillUsageSnapshot> {
    // Concurrent requests in one window share a scan; subsequent requests always see a fresh snapshot.
    const pending = this._pending ?? this.scan();
    this._pending = pending;
    try {
      const snapshot = await pending;
      return { ...snapshot, ...querySkillUsage(snapshot.entries, query) };
    } finally {
      if (this._pending === pending) {
        this._pending = undefined;
      }
    }
  }

  private async scan(): Promise<{ entries: SkillUsage[]; scannedFiles: number; issues: string[] }> {
    const roots = this._roots();
    if (roots.remote) {
      return {
        entries: [],
        scannedFiles: 0,
        issues: ["Local-computer discovery is unavailable in a remote extension host. Open a local VS Code window."],
      };
    }
    const issues = new Set<string>();
    const issue = (message: string): void => {
      issues.add(message);
    };
    const readSmall = createMetadataReader(issue);
    const { candidates } = await discoverSessionFiles(roots, issue, readSmall);
    let bytes = 0;
    let scannedFiles = 0;
    const entries = new Map<string, SkillUsage>();
    const canonical = new Set<string>();
    for (const candidate of candidates) {
      try {
        const real = await fs.realpath(candidate.file);
        const key = process.platform === "win32" ? real.toLowerCase() : real;
        if (canonical.has(key)) {
          continue;
        }
        canonical.add(key);
        const size = (await fs.stat(real)).size;
        if (size > MAX_FILE_BYTES || bytes + size > MAX_SCAN_BYTES) {
          issue("Read budget reached (16 MiB/file, 128 MiB/refresh); oversized or remaining logs were skipped.");
          continue;
        }
        bytes += size;
        const input = await readBounded(real, Math.min(MAX_FILE_BYTES, MAX_SCAN_BYTES - bytes + size));
        if (input === undefined) {
          issue("A session changed or exceeded its read limit; refresh to retry.");
          continue;
        }
        bytes += Buffer.byteLength(input) - size;
        let metadata: unknown;
        if (candidate.metadata) {
          const yaml = await readSmall(candidate.metadata);
          if (yaml) {
            try {
              metadata = parseYaml(yaml, { maxAliasCount: 0 });
            } catch {
              issue("Some Copilot metadata is unsupported or incomplete.");
            }
          }
        }
        const parsed = parseSessionFile(candidate, input, metadata);
        scannedFiles++;
        if (parsed.malformed) {
          issue("Some incomplete, malformed, unsupported or over-limit journal records were skipped; refresh to retry.");
        }
        for (const entry of parsed.entries) {
          const previous = entries.get(entry.id);
          entries.set(
            entry.id,
            !previous
              ? entry
              : {
                  ...previous,
                  skill: previous.skill === "Unknown skill" ? entry.skill : previous.skill,
                  source: previous.source === "unknown" ? entry.source : previous.source,
                  status: previous.status === "unknown" ? entry.status : previous.status,
                  invocation: previous.invocation === "unknown" ? entry.invocation : previous.invocation,
                  timestamp: previous.timestamp ?? entry.timestamp,
                  durationMs: previous.durationMs ?? entry.durationMs,
                  folder: previous.folder ?? entry.folder,
                  project: previous.project ?? entry.project,
                  pullRequest: previous.pullRequest ?? entry.pullRequest,
                  headCommit: previous.headCommit ?? entry.headCommit,
                  trigger: previous.trigger ?? entry.trigger,
                }
          );
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          issue("Some session files could not be imported.");
        }
      }
    }
    if (issues.size) {
      this._logging.warn(`Skills usage import completed with ${issues.size} coverage warning(s). No source content is logged.`);
    }
    return { entries: [...entries.values()], scannedFiles, issues: [...issues] };
  }
}
