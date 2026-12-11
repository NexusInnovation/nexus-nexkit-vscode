import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { ParsedUsage, parseCopilotEvents, parseVSCodeChat } from "./parsers";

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

/** Comparison key for paths: Windows paths are case-insensitive (e.g. "c:\\" from fsPath vs "C:\\" from APPDATA). */
export function pathKey(file: string): string {
  const normalized = path.normalize(file);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

const uniquePaths = (paths: string[]): string[] => [...new Map(paths.map((p) => [pathKey(p), p])).values()];

export const MAX_FILE_BYTES = 16 * 1024 * 1024;
export const METADATA_BYTES = 64 * 1024;
export const REMOTE_HOST_ISSUE =
  "Local-computer discovery is unavailable in a remote extension host. Open a local VS Code window.";
const MAX_FILES = 2000;
const MAX_DIRECTORY_ENTRIES = 10000;
const MAX_ROOTS = 20;

export interface SessionCandidate {
  file: string;
  kind: "copilot" | "vscode";
  folder?: string;
  project?: string;
  metadata?: string;
}

/** A directory to watch and the glob pattern of session logs below it. */
export interface WatchTarget {
  base: string;
  pattern: string;
}

const CLI_PATTERN = "*/events.jsonl";
const WORKSPACE_PATTERN = "*/chatSessions/*.{jsonl,json}";
const EMPTY_WINDOW_PATTERN = "*.{jsonl,json}";
const SESSION_FILE = /\.(jsonl|json)$/i;

export async function readBounded(file: string, limit: number): Promise<string | undefined> {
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

/** Reads small metadata files within a shared 8 MiB budget. */
export function createMetadataReader(issue: (message: string) => void): (file: string) => Promise<string | undefined> {
  let metadataBytes = 0;
  return async (file: string): Promise<string | undefined> => {
    if (metadataBytes >= 8 * 1024 * 1024) {
      issue("Metadata read budget reached; project/source coverage is partial.");
      return undefined;
    }
    try {
      const content = await readBounded(file, METADATA_BYTES);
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
}

function workspaceFolders(metadata: string | undefined, issue: (message: string) => void): { folder?: string; project?: string } {
  if (!metadata) {
    return {};
  }
  try {
    const value = JSON.parse(metadata);
    return {
      ...(typeof value.folder === "string" && value.folder.startsWith("file:") ? { folder: fileURLToPath(value.folder) } : {}),
      ...(typeof value.workspace === "string" && value.workspace.startsWith("file:")
        ? { project: fileURLToPath(value.workspace) }
        : {}),
    };
  } catch {
    issue("Some workspace metadata is unsupported or incomplete.");
    return {};
  }
}

export async function discoverSessionFiles(
  roots: SkillsUsageRoots,
  issue: (message: string) => void,
  readSmall: (file: string) => Promise<string | undefined> = createMetadataReader(issue)
): Promise<{ candidates: SessionCandidate[]; watchTargets: WatchTarget[] }> {
  if (roots.copilotHomes.length > MAX_ROOTS || roots.userDataRoots.length > MAX_ROOTS) {
    issue("Source root limit (20 per type) reached; coverage is partial.");
  }
  let discovered = 0;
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
  const candidates: SessionCandidate[] = [];
  const watchTargets: WatchTarget[] = [];
  const add = (candidate: SessionCandidate): void => {
    if (candidates.length < MAX_FILES) {
      candidates.push(candidate);
    } else {
      issue("Session file limit (2,000) reached; coverage is partial.");
    }
  };
  for (const home of uniquePaths(roots.copilotHomes).slice(0, MAX_ROOTS)) {
    const directory = path.join(home, "session-state");
    watchTargets.push({ base: directory, pattern: CLI_PATTERN });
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
  const users = new Map<string, string>();
  const addUser = (user: string): void => {
    if (!users.has(pathKey(user))) {
      users.set(pathKey(user), user);
    }
  };
  roots.userDataRoots.slice(0, MAX_ROOTS).forEach((root) => addUser(path.join(root, "User")));
  if (roots.activeUserRoot) {
    addUser(roots.activeUserRoot);
  }
  for (const user of [...users.values()]) {
    for (const profile of await list(path.join(user, "profiles"))) {
      if (profile.directory) {
        addUser(path.join(user, "profiles", profile.name));
      }
    }
  }
  for (const user of users.values()) {
    const storage = path.join(user, "workspaceStorage");
    const emptyWindows = path.join(user, "globalStorage", "emptyWindowChatSessions");
    watchTargets.push({ base: storage, pattern: WORKSPACE_PATTERN }, { base: emptyWindows, pattern: EMPTY_WINDOW_PATTERN });
    const sessions = async (directory: string, folder?: string, project?: string): Promise<void> => {
      for (const file of await list(directory)) {
        if (!file.directory && SESSION_FILE.test(file.name)) {
          add({ file: path.join(directory, file.name), kind: "vscode", folder, project });
        }
      }
    };
    for (const workspace of await list(storage)) {
      if (!workspace.directory) {
        continue;
      }
      const root = path.join(storage, workspace.name);
      const { folder, project } = workspaceFolders(await readSmall(path.join(root, "workspace.json")), issue);
      await sessions(path.join(root, "chatSessions"), folder, project);
    }
    await sessions(emptyWindows);
  }
  return { candidates, watchTargets };
}

/** Maps a path reported by a watcher back to the session candidate it represents, or undefined. */
export async function candidateFromPath(file: string, targets: WatchTarget[]): Promise<SessionCandidate | undefined> {
  for (const target of targets) {
    const relative = path.relative(target.base, file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      continue;
    }
    const segments = relative.split(path.sep);
    if (target.pattern === CLI_PATTERN && segments.length === 2 && segments[1] === "events.jsonl") {
      return { file, kind: "copilot", metadata: path.join(path.dirname(file), "workspace.yaml") };
    }
    if (
      target.pattern === WORKSPACE_PATTERN &&
      segments.length === 3 &&
      segments[1] === "chatSessions" &&
      SESSION_FILE.test(file)
    ) {
      let metadata: string | undefined;
      try {
        metadata = await readBounded(path.join(target.base, segments[0], "workspace.json"), METADATA_BYTES);
      } catch {
        metadata = undefined;
      }
      return { file, kind: "vscode", ...workspaceFolders(metadata, () => undefined) };
    }
    if (target.pattern === EMPTY_WINDOW_PATTERN && segments.length === 1 && SESSION_FILE.test(file)) {
      return { file, kind: "vscode" };
    }
  }
  return undefined;
}

export function parseSessionFile(candidate: SessionCandidate, input: string, metadata?: unknown): ParsedUsage {
  if (candidate.kind === "copilot") {
    return parseCopilotEvents(input, path.basename(path.dirname(candidate.file)), metadata);
  }
  const id = path.basename(candidate.file).replace(SESSION_FILE, "");
  return parseVSCodeChat(
    candidate.file.toLowerCase().endsWith(".json") ? JSON.stringify({ kind: 0, v: JSON.parse(input) }) : input,
    id,
    candidate.folder,
    candidate.project
  );
}
