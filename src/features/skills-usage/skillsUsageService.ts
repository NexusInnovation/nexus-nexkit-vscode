import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { parse as parseYaml } from "yaml";
import { SkillUsage, SkillUsageQuery, SkillUsageSnapshot } from "./models";
import { parseCopilotEvents, parseVSCodeChat } from "./parsers";
import { querySkillUsage } from "./query";

export interface SkillsUsageRoots {
  /** Copilot home directories (containing session-state). */
  copilotHomes: string[];
  /** VS Code user-data directories (containing User). */
  userDataRoots: string[];
  /** Active profile User directory, including portable/custom installations. */
  activeUserRoot?: string;
  remote?: boolean;
}

export function defaultSkillsRoots(activeUserRoot?: string): SkillsUsageRoots {
  const config =
    process.platform === "win32"
      ? (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"))
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Application Support")
        : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"));
  return {
    copilotHomes: [...new Set([process.env.COPILOT_HOME, path.join(os.homedir(), ".copilot")].filter((v): v is string => !!v))],
    userDataRoots: [path.join(config, "Code"), path.join(config, "Code - Insiders")],
    activeUserRoot,
  };
}

const MAX_FILES = 2000;
const MAX_DIRECTORY_ENTRIES = 10000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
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
    if (roots.copilotHomes.length > 20 || roots.userDataRoots.length > 20) {
      issue("Source root limit (20 per type) reached; coverage is partial.");
    }
    let discovered = 0;
    let metadataBytes = 0;
    const list = async (directory: string): Promise<{ name: string; directory: boolean }[]> => {
      const result: { name: string; directory: boolean }[] = [];
      try {
        const handle = await fs.opendir(directory);
        for await (const entry of handle) {
          if (discovered++ >= MAX_DIRECTORY_ENTRIES) {
            issue("Directory discovery limit reached; coverage is partial.");
            break;
          }
          if (!entry.isSymbolicLink()) {
            result.push({ name: entry.name, directory: entry.isDirectory() });
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          issue("Some source directories could not be read.");
        }
      }
      return result.sort((a, b) => a.name.localeCompare(b.name));
    };
    const readSmall = async (file: string): Promise<string | undefined> => {
      if (metadataBytes >= 8 * 1024 * 1024) {
        issue("Metadata read budget reached; project/source coverage is partial.");
        return undefined;
      }
      try {
        const content = await this.readBounded(file, 64 * 1024);
        if (content !== undefined) {
          metadataBytes += Buffer.byteLength(content);
        } else {
          issue("Some session metadata exceeded its size limit.");
        }
        return content;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          issue("Some session metadata could not be read.");
        }
        return undefined;
      }
    };
    const candidates: { file: string; kind: "copilot" | "vscode"; folder?: string; project?: string; metadata?: string }[] = [];
    const add = (candidate: (typeof candidates)[number]): void => {
      if (candidates.length < MAX_FILES) {
        candidates.push(candidate);
      } else {
        issue("Session file limit (2,000) reached; coverage is partial.");
      }
    };
    for (const home of [...new Set(roots.copilotHomes)].slice(0, 20)) {
      const directory = path.join(home, "session-state");
      for (const session of await list(directory)) {
        if (session.directory) {
          add({
            file: path.join(directory, session.name, "events.jsonl"),
            kind: "copilot",
            metadata: path.join(directory, session.name, "workspace.yaml"),
          });
        }
      }
    }
    const users = new Set(roots.userDataRoots.slice(0, 20).map((root) => path.join(root, "User")));
    if (roots.activeUserRoot) {
      users.add(roots.activeUserRoot);
    }
    for (const user of [...users]) {
      for (const profile of await list(path.join(user, "profiles"))) {
        if (profile.directory) {
          users.add(path.join(user, "profiles", profile.name));
        }
      }
    }
    for (const user of users) {
      const storage = path.join(user, "workspaceStorage");
      const sessions = async (directory: string, folder?: string, project?: string): Promise<void> => {
        for (const file of await list(directory)) {
          if (!file.directory && /\.(jsonl|json)$/i.test(file.name)) {
            add({ file: path.join(directory, file.name), kind: "vscode", folder, project });
          }
        }
      };
      for (const workspace of await list(storage)) {
        if (!workspace.directory) {
          continue;
        }
        const root = path.join(storage, workspace.name);
        let folder: string | undefined;
        let project: string | undefined;
        const metadata = await readSmall(path.join(root, "workspace.json"));
        if (metadata) {
          try {
            const value = JSON.parse(metadata);
            if (typeof value.folder === "string" && value.folder.startsWith("file:")) {
              folder = fileURLToPath(value.folder);
            }
            if (typeof value.workspace === "string" && value.workspace.startsWith("file:")) {
              project = fileURLToPath(value.workspace);
            }
          } catch {
            issue("Some workspace metadata is unsupported or incomplete.");
          }
        }
        await sessions(path.join(root, "chatSessions"), folder, project);
      }
      await sessions(path.join(user, "globalStorage", "emptyWindowChatSessions"));
    }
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
        const input = await this.readBounded(real, Math.min(MAX_FILE_BYTES, MAX_SCAN_BYTES - bytes + size));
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
        const id = path.basename(candidate.file).replace(/\.(jsonl|json)$/i, "");
        const parsed =
          candidate.kind === "copilot"
            ? parseCopilotEvents(input, path.basename(path.dirname(candidate.file)), metadata)
            : parseVSCodeChat(
                candidate.file.endsWith(".json") ? JSON.stringify({ kind: 0, v: JSON.parse(input) }) : input,
                id,
                candidate.folder,
                candidate.project
              );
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

  private async readBounded(file: string, limit: number): Promise<string | undefined> {
    const handle = await fs.open(file, "r");
    try {
      const size = (await handle.stat()).size;
      if (size > limit) {
        return undefined;
      }
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
        if (!bytesRead) {
          return undefined;
        }
        offset += bytesRead;
      }
      return buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  }
}
