import { SkillInvocation, SkillSource, SkillUsage } from "./models";

type Obj = Record<string, any>;
const MAX_RECORDS = 100000;
const object = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.slice(0, 2048) : undefined;
const time = (value: unknown): number | undefined => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};
const duration = (start?: number, end?: number): number | undefined =>
  start !== undefined && end !== undefined && end >= start ? end - start : undefined;

function invocation(trigger: unknown): SkillInvocation {
  return trigger === "user-invoked"
    ? "explicit"
    : trigger === "agent-invoked" || trigger === "context-load"
      ? "implicit"
      : "unknown";
}

/** Session context for the live view only; never copied into a SkillUsage. */
export interface ParsedSession {
  id: string;
  /** Raw conversation or session title, often derived from the first prompt. */
  title?: string;
  startedAt?: number;
}

export interface ParsedUsage {
  entries: SkillUsage[];
  malformed: number;
  session: ParsedSession;
}

type CorrelatableTool = { callId: string; entry: SkillUsage; eventId?: string; completionId?: string };

function jsonLines(input: string): { values: Obj[]; malformed: number } {
  const values: Obj[] = [];
  let malformed = 0;
  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    if (values.length + malformed >= MAX_RECORDS) {
      malformed++;
      break;
    }
    try {
      values.push(object(JSON.parse(line)));
    } catch {
      malformed++;
    }
  }
  return { values, malformed };
}

function clientSource(value: unknown): SkillSource {
  if (typeof value !== "string") {
    return "unknown";
  }
  if (/^(copilot[- ]?cli|cli)$/i.test(value)) {
    return "cli";
  }
  if (/^(vscode|vs[- ]?code|copilot[- ]?vscode)$/i.test(value)) {
    return "vscode";
  }
  return "unknown";
}

/** Project only allowlisted metadata; never retain messages, arguments or tool results. */
export function parseCopilotEvents(input: string, fallbackSessionId: string, metadata: unknown = {}): ParsedUsage {
  const { values, malformed } = jsonLines(input);
  const start = values.find((e) => e.type === "session.start");
  const data = object(start?.data);
  const context = object(data.context);
  const sessionId = text(data.sessionId) ?? fallbackSessionId;
  const meta = object(metadata);
  const recordedClient = (e: Obj): unknown => {
    const d = object(e.data);
    return d.client_name ?? d.last_client_name ?? e.client_name ?? e.last_client_name;
  };
  const hasClientTimeline = values.some((e) => clientSource(recordedClient(e)) !== "unknown");
  let source: SkillSource = hasClientTimeline ? "unknown" : clientSource(meta.client_name ?? meta.last_client_name);
  const base = {
    sessionId,
    project: text(context.repository) ?? text(meta.repository),
    folder: text(context.cwd) ?? text(context.gitRoot) ?? text(meta.cwd),
    headCommit: text(context.headCommit),
    pullRequest: text(context.pullRequestUrl) ?? text(context.pullRequest),
  };
  const tools = new Map<string, CorrelatableTool>();
  const toolsByEventId = new Map<string, CorrelatableTool>();
  const toolsByCompletionId = new Map<string, CorrelatableTool>();
  const forgetTool = (tool: CorrelatableTool): void => {
    if (tools.get(tool.callId) === tool) {
      tools.delete(tool.callId);
    }
    if (tool.eventId && toolsByEventId.get(tool.eventId) === tool) {
      toolsByEventId.delete(tool.eventId);
    }
    if (tool.completionId && toolsByCompletionId.get(tool.completionId) === tool) {
      toolsByCompletionId.delete(tool.completionId);
    }
  };
  const activeTool = (tool?: CorrelatableTool): CorrelatableTool | undefined =>
    tool && tools.get(tool.callId) === tool ? tool : undefined;
  const native: { entry: SkillUsage; callId?: string; parentId?: string }[] = [];
  const seen = new Set<string>();
  for (const [index, e] of values.entries()) {
    const d = object(e.data);
    if (recordedClient(e) !== undefined) {
      source = clientSource(recordedClient(e));
    }
    const eventId = text(e.id);
    if (eventId && seen.has(eventId)) {
      continue;
    }
    if (eventId) {
      seen.add(eventId);
    }
    const callId = text(d.toolCallId);
    if (e.type === "tool.execution_start" && /^skill$/i.test(d.toolName ?? "") && callId) {
      const args = object(d.arguments);
      const previous = tools.get(callId);
      if (previous) {
        forgetTool(previous);
      }
      const tool: CorrelatableTool = {
        callId,
        eventId,
        entry: {
          ...base,
          source,
          id: `skill-tool:${sessionId}:${callId}`,
          skill: text(args.skill) ?? text(args.name) ?? "Unknown skill",
          timestamp: time(e.timestamp),
          invocation: "unknown",
          evidence: "skill tool",
          status: "unknown",
        },
      };
      tools.set(callId, tool);
      if (eventId) {
        toolsByEventId.set(eventId, tool);
      }
    } else if (e.type === "tool.execution_complete" && callId && tools.has(callId)) {
      const tool = tools.get(callId)!;
      tool.completionId = eventId;
      if (eventId) {
        toolsByCompletionId.set(eventId, tool);
      }
      tool.entry.durationMs = duration(tool.entry.timestamp, time(e.timestamp));
      tool.entry.status = d.success === true ? "succeeded" : d.success === false ? "failed" : "unknown";
    } else if (e.type === "skill.invoked") {
      native.push({
        callId,
        parentId: text(e.parentId),
        entry: {
          ...base,
          source,
          id: `copilot:${sessionId}:${eventId ?? `invoked-${index}`}`,
          skill: text(d.name) ?? text(d.skillName) ?? text(d.skill) ?? "Unknown skill",
          timestamp: time(e.timestamp),
          invocation: invocation(d.trigger),
          trigger: text(d.trigger),
          evidence: "skill.invoked",
          status: "unknown",
        },
      });
    }
  }
  const entries: SkillUsage[] = [];
  for (const n of native) {
    // Native skill events can reference the completed tool event, after its end timestamp.
    const tool =
      activeTool(n.callId ? tools.get(n.callId) : undefined) ??
      activeTool(n.parentId ? toolsByEventId.get(n.parentId) : undefined) ??
      activeTool(n.parentId ? toolsByCompletionId.get(n.parentId) : undefined);
    if (tool) {
      n.entry.id = tool.entry.id;
      if (n.entry.skill === "Unknown skill") {
        n.entry.skill = tool.entry.skill;
      }
      n.entry.timestamp ??= tool.entry.timestamp;
      n.entry.durationMs = tool.entry.durationMs;
      n.entry.status = tool.entry.status;
      forgetTool(tool);
    }
    entries.push(n.entry);
  }
  return {
    entries: [...entries, ...[...tools.values()].map((t) => t.entry)],
    malformed,
    session: { id: sessionId, title: text(meta.name), startedAt: time(start?.timestamp) },
  };
}

const unsafeKeys = new Set(["__proto__", "prototype", "constructor"]);

/** Replay the session journal before inspecting tools, so repeated snapshots cannot inflate counts. */
export function replayChat(input: string): { state: Obj; malformed: number } {
  const parsed = jsonLines(input);
  let state: Obj = {};
  for (const mutation of parsed.values) {
    if (mutation.kind === 0) {
      if (!mutation.v || typeof mutation.v !== "object" || Array.isArray(mutation.v)) {
        parsed.malformed++;
        continue;
      }
      state = object(mutation.v);
      continue;
    }
    const keys: unknown[] = mutation.k;
    if (
      !Array.isArray(keys) ||
      !keys.length ||
      keys.length > 32 ||
      keys.some((k) => !(typeof k === "string" || (Number.isInteger(k) && Number(k) >= 0)) || unsafeKeys.has(String(k)))
    ) {
      parsed.malformed++;
      continue;
    }
    let target: any = state;
    let valid = true;
    for (const key of keys.slice(0, -1)) {
      if (!target || typeof target !== "object" || !Object.hasOwn(target, String(key))) {
        valid = false;
        break;
      }
      target = target[String(key)];
    }
    if (!valid || !target || typeof target !== "object") {
      parsed.malformed++;
      continue;
    }
    const last = String(keys[keys.length - 1]);
    if (
      Array.isArray(target) &&
      ((/^\d+$/.test(last) && Number(last) > MAX_RECORDS) ||
        (last === "length" && (!Number.isInteger(mutation.v) || mutation.v < 0 || mutation.v > MAX_RECORDS)))
    ) {
      parsed.malformed++;
      continue;
    }
    if (mutation.kind === 1) {
      target[last] = mutation.v;
    } else if (
      mutation.kind === 2 &&
      (Array.isArray(mutation.v) || mutation.v === undefined) &&
      (mutation.i === undefined || (Number.isInteger(mutation.i) && mutation.i >= 0)) &&
      (Array.isArray(mutation.v) || mutation.i !== undefined)
    ) {
      if (!Object.hasOwn(target, last)) {
        target[last] = [];
      }
      if (Array.isArray(target[last])) {
        // A start index splices the array from that index before appending.
        if (mutation.i !== undefined) {
          target[last].splice(mutation.i);
        }
        const items: unknown[] = Array.isArray(mutation.v) ? mutation.v : [];
        const remaining = MAX_RECORDS - target[last].length;
        if (items.length > remaining) {
          parsed.malformed++;
        }
        for (const item of items.slice(0, Math.max(0, remaining))) {
          target[last].push(item);
        }
      } else {
        parsed.malformed++;
      }
    } else {
      parsed.malformed++;
    }
  }
  return { state, malformed: parsed.malformed };
}

function linkedSkill(tool: Obj): string | undefined {
  const uris = object(object(tool.invocationMessage).uris);
  for (const value of Object.values(uris)) {
    const uri = object(value);
    if (uri.scheme !== "file" || uri.query !== "vscodeLinkType=skill" || typeof uri.path !== "string") {
      continue;
    }
    const match = /(?:^|\/)([^/]+)\/SKILL\.md$/i.exec(uri.path);
    if (match) {
      return text(match[1]);
    }
  }
  return undefined;
}

function attachedSkill(raw: unknown): string | undefined {
  const variable = object(raw);
  if (variable.kind !== "promptFile") {
    return undefined;
  }
  let location: unknown = typeof variable.value === "string" ? variable.value : object(variable.value).path;
  if (typeof location !== "string") {
    return undefined;
  }
  if (typeof variable.value === "string") {
    try {
      location = decodeURIComponent(location as string);
    } catch {
      return undefined;
    }
  }
  const match = /(?:^|\/)([^/]+)\/SKILL\.md$/i.exec(location as string);
  return match ? text(match[1]) : undefined;
}

type Status = SkillUsage["status"];
interface Trace {
  evidence: "skill tool" | "skill read";
  start?: number;
  end?: number;
  status: Status;
}
interface Load {
  skill: string;
  attachedAt?: number;
  attached: boolean;
  traces: Trace[];
}

function toolStatus(tool: Obj): Status {
  const failed =
    tool.resultError !== undefined || object(tool.resultDetails).isError === true || object(tool.isConfirmed).type === 0;
  return failed ? "failed" : tool.isComplete === true ? "succeeded" : "unknown";
}

/** One load per (request, skill): attachments, skill tools and marked reads of the same skill merge. */
function mergeLoad(
  load: Load,
  base: Omit<SkillUsage, "skill" | "evidence" | "invocation" | "status">,
  explicit: boolean
): SkillUsage {
  const starts = load.traces.map((t) => t.start).filter((v): v is number => v !== undefined);
  const firstStart = starts.length ? Math.min(...starts) : undefined;
  const ends = load.traces.map((t) => t.end).filter((v): v is number => v !== undefined);
  const lastEnd = ends.length ? Math.max(...ends) : undefined;
  const times = [load.attachedAt, firstStart].filter((v): v is number => v !== undefined);
  const statuses: Status[] = [...(load.attached ? ["succeeded" as Status] : []), ...load.traces.map((t) => t.status)];
  return {
    ...base,
    skill: load.skill,
    evidence: load.attached ? "skill attachment" : load.traces[0].evidence,
    invocation: load.attached && explicit ? "explicit" : "implicit",
    timestamp: times.length ? Math.min(...times) : undefined,
    durationMs: duration(firstStart, lastEnd),
    status: statuses.includes("succeeded") ? "succeeded" : statuses.includes("failed") ? "failed" : "unknown",
  };
}

export function parseVSCodeChat(input: string, fallbackSessionId: string, folder?: string, project?: string): ParsedUsage {
  const replayed = replayChat(input);
  const { state } = replayed;
  let malformed = replayed.malformed;
  const sessionId = text(state.sessionId) ?? fallbackSessionId;
  const entries = new Map<string, SkillUsage>();
  const requests = Array.isArray(state.requests) ? state.requests : [];
  if (requests.length > MAX_RECORDS) {
    malformed++;
  }
  for (const [index, rawRequest] of requests.slice(0, MAX_RECORDS).entries()) {
    const request = object(rawRequest);
    const requestId = text(request.requestId) ?? `request-${index}`;
    const parts = object(request.message).parts;
    const slashPrompt = Array.isArray(parts) && parts.some((part) => object(part).kind === "prompt");
    const loads = new Map<string, Load>();
    const load = (skill: string): Load => {
      const existing = loads.get(skill) ?? { skill, attached: false, traces: [] };
      loads.set(skill, existing);
      return existing;
    };
    const variables = object(request.variableData).variables;
    for (const variable of Array.isArray(variables) ? variables.slice(0, MAX_RECORDS) : []) {
      const skill = attachedSkill(variable);
      if (skill) {
        const attached = load(skill);
        attached.attached = true;
        attached.attachedAt = time(request.timestamp);
      }
    }
    const response = Array.isArray(request.response) ? request.response : [];
    if (response.length > MAX_RECORDS) {
      malformed++;
    }
    for (const raw of response.slice(0, MAX_RECORDS)) {
      const tool = object(raw);
      if (!["toolInvocationSerialized", "toolInvocation"].includes(tool.kind)) {
        continue;
      }
      const isSkillTool = tool.toolId === "skill";
      if (!isSkillTool && tool.toolId !== "copilot_readFile") {
        continue;
      }
      const skill = linkedSkill(tool);
      const trace: Trace = {
        evidence: isSkillTool ? "skill tool" : "skill read",
        start: time(tool.startedAt),
        end: time(tool.completedAt),
        status: toolStatus(tool),
      };
      if (skill) {
        load(skill).traces.push(trace);
        continue;
      }
      const callId = text(tool.toolCallId);
      if (!isSkillTool || !callId) {
        continue;
      }
      // A skill tool without a proven skill link cannot be merged with anything else.
      const id = `skill-tool:${sessionId}:${callId}`;
      entries.set(id, {
        id,
        sessionId,
        skill: "Unknown skill",
        source: "vscode",
        evidence: "skill tool",
        invocation: "implicit",
        folder,
        project,
        timestamp: trace.start,
        durationMs: duration(trace.start, trace.end),
        status: trace.status,
      });
    }
    for (const merged of loads.values()) {
      const id = `skill:${sessionId}:${requestId}:${merged.skill}`;
      entries.set(id, mergeLoad(merged, { id, sessionId, source: "vscode", folder, project }, slashPrompt));
    }
  }
  return {
    entries: [...entries.values()],
    malformed,
    session: { id: sessionId, title: text(state.customTitle), startedAt: time(state.creationDate) },
  };
}
