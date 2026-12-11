import * as assert from "assert";
import { promises as fs } from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { parseCopilotEvents, parseVSCodeChat, replayChat } from "../../src/features/skills-usage/parsers";
import { querySkillUsage } from "../../src/features/skills-usage/query";
import { SkillsUsageService } from "../../src/features/skills-usage/skillsUsageService";
import { candidateFromPath, discoverSessionFiles } from "../../src/features/skills-usage/sessionFiles";
import { SkillUsage } from "../../src/features/skills-usage/models";
import { initialAppState } from "../../src/features/panel-ui/webview/types/appState";
import { applySkillsUsageMessage } from "../../src/features/panel-ui/webview/utils/skillsUsageState";

const jsonl = (...values: unknown[]): string => values.map((value) => JSON.stringify(value)).join("\n");
const event = (type: string, data: unknown, timestamp?: number, id?: string, parentId?: string): unknown => ({
  type,
  data,
  timestamp,
  id,
  parentId,
});
const skillTool = (extra: object = {}): object => ({
  kind: "toolInvocationSerialized",
  toolId: "skill",
  toolCallId: "call",
  startedAt: 100,
  completedAt: 362,
  isComplete: true,
  isConfirmed: { type: 1 },
  invocationMessage: {
    uris: {
      "file:///skills/testing/SKILL.md?vscodeLinkType%3Dskill": {
        scheme: "file",
        path: "/skills/testing/SKILL.md",
        query: "vscodeLinkType=skill",
      },
    },
  },
  ...extra,
});
const chat = (response: unknown[]): string => jsonl({ kind: 0, v: { sessionId: "chat", requests: [{ response }] } });

suite("Unit: skills usage metadata", () => {
  test("native events and corresponding tool calls count once with measured load interval", () => {
    const input = jsonl(
      event("session.start", {
        sessionId: "s",
        producer: "copilot-agent",
        context: {
          cwd: "C:\\project",
          repository: "owner/repo",
          headCommit: "initial",
          pullRequestUrl: "https://github.com/o/r/pull/42",
        },
      }),
      event(
        "tool.execution_start",
        { toolCallId: "call", toolName: "skill", arguments: { skill: "test", secret: "PRIVATE" } },
        100
      ),
      event("tool.execution_complete", { toolCallId: "call", success: false, error: "PRIVATE" }, 125, "complete"),
      event("skill.invoked", { name: "test", trigger: "user-invoked", content: "PRIVATE" }, 130, "native", "complete"),
      event("skill.invoked", { name: "test", trigger: "user-invoked", content: "PRIVATE" }, 130, "native", "complete")
    );
    const { entries } = parseCopilotEvents(input, "fallback", { last_client_name: "copilot-cli" });
    assert.strictEqual(entries.length, 1);
    assert.deepStrictEqual(
      {
        duration: entries[0].durationMs,
        source: entries[0].source,
        status: entries[0].status,
        invocation: entries[0].invocation,
        commit: entries[0].headCommit,
      },
      { duration: 25, source: "cli", status: "failed", invocation: "explicit", commit: "initial" }
    );
    assert.ok(!JSON.stringify(entries).includes("PRIVATE"));
  });

  test("unknown timestamps, statuses and interfaces are never invented", () => {
    const { entries } = parseCopilotEvents(
      jsonl(
        event("session.start", { producer: "copilot-agent" }),
        event("tool.execution_start", { toolCallId: "c", toolName: "Skill", arguments: { name: "testing" } }),
        event("tool.execution_complete", { toolCallId: "c" }),
        event("skill.invoked", { name: "other", trigger: "context-load" })
      ),
      "s"
    );
    assert.strictEqual(entries.length, 2);
    assert.ok(entries.every((e) => e.timestamp === undefined && e.durationMs === undefined && e.source === "unknown"));
    assert.ok(entries.every((e) => e.status === "unknown"));
    assert.strictEqual(entries.find((e) => e.skill === "other")?.invocation, "implicit");
  });

  test("retains distinct repeated loads and does not infer a PR or produced commit from text", () => {
    const { entries } = parseCopilotEvents(
      jsonl(
        event("skill.invoked", { name: "test", trigger: "agent-invoked", content: "PR #42 commit deadbeef" }, 100, "a"),
        event("skill.invoked", { name: "test", trigger: "agent-invoked" }, 200, "b"),
        event("tool.execution_complete", { toolCallId: "orphan", success: true })
      ),
      "s"
    );
    assert.strictEqual(entries.length, 2);
    assert.ok(entries.every((e) => e.invocation === "implicit" && !e.pullRequest && !e.headCommit));
  });

  test("proven client metadata distinguishes VS Code-hosted Copilot event logs", () => {
    const entries = parseCopilotEvents(
      jsonl(event("session.start", { client_name: "vscode" }), event("skill.invoked", { name: "testing" })),
      "s"
    ).entries;
    assert.strictEqual(entries[0].source, "vscode");
  });

  test("resumed sessions do not retroactively label earlier loads with a later interface", () => {
    const entries = parseCopilotEvents(
      jsonl(
        event("skill.invoked", { name: "before" }, 50),
        event("session.resume", { client_name: "cli" }, 100),
        event("skill.invoked", { name: "cli" }, 110),
        event("session.resume", { client_name: "vscode" }, 120),
        event("skill.invoked", { name: "vscode" }, 130)
      ),
      "s",
      { last_client_name: "vscode" }
    ).entries;
    assert.deepStrictEqual(
      entries.map((e) => e.source),
      ["unknown", "cli", "vscode"]
    );
  });

  test("coincident same-name loads are not merged without native correlation", () => {
    const entries = parseCopilotEvents(
      jsonl(
        event("tool.execution_start", { toolCallId: "c", toolName: "skill", arguments: { skill: "test" } }, 100),
        event("skill.invoked", { name: "test", trigger: "user-invoked" }, 110),
        event("tool.execution_complete", { toolCallId: "c", success: false }, 120)
      ),
      "s"
    ).entries;
    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries.find((e) => e.evidence === "skill.invoked")?.status, "unknown");
  });

  test("native events use correlated tool metadata when their name or timestamp is absent", () => {
    const entries = parseCopilotEvents(
      jsonl(
        event("tool.execution_start", { toolCallId: "call", toolName: "skill", arguments: { skill: "testing" } }, 100, "start"),
        event("tool.execution_complete", { toolCallId: "call", success: true }, 125, "complete"),
        event("skill.invoked", { trigger: "user-invoked" }, undefined, "native", "complete")
      ),
      "s"
    ).entries;

    assert.strictEqual(entries.length, 1);
    assert.deepStrictEqual(
      {
        skill: entries[0].skill,
        timestamp: entries[0].timestamp,
        durationMs: entries[0].durationMs,
        status: entries[0].status,
      },
      { skill: "testing", timestamp: 100, durationMs: 25, status: "succeeded" }
    );
  });

  test("a tool match is consumed once across native events", () => {
    const entries = parseCopilotEvents(
      jsonl(
        event("tool.execution_start", { toolCallId: "call", toolName: "skill", arguments: { skill: "testing" } }, 100, "start"),
        event("skill.invoked", { name: "testing" }, 110, "native-1", "start"),
        event("skill.invoked", { name: "testing" }, 120, "native-2", "start")
      ),
      "s"
    ).entries;

    assert.strictEqual(entries.length, 2);
    assert.strictEqual(entries[0].id, "skill-tool:s:call");
    assert.strictEqual(entries[1].id, "copilot:s:native-2");
  });

  test("correlates large native journals through event indexes", () => {
    const count = 10_000;
    const starts = Array.from({ length: count }, (_, index) =>
      event(
        "tool.execution_start",
        { toolCallId: `call-${index}`, toolName: "skill", arguments: { skill: `skill-${index}` } },
        index,
        `start-${index}`
      )
    );
    const invocations = Array.from({ length: count }, (_, index) => {
      const toolIndex = count - index - 1;
      return event("skill.invoked", {}, undefined, `native-${index}`, `start-${toolIndex}`);
    });

    const entries = parseCopilotEvents(jsonl(...starts, ...invocations), "s").entries;

    assert.strictEqual(entries.length, count);
    assert.strictEqual(entries[0].skill, `skill-${count - 1}`);
    assert.strictEqual(entries[0].timestamp, count - 1);
    assert.strictEqual(entries[count - 1].skill, "skill-0");
    assert.strictEqual(entries[count - 1].timestamp, 0);
  });

  test("replays snapshots, append and nested set mutations without double counting", () => {
    const input = jsonl(
      { kind: 0, v: { sessionId: "s", requests: [] } },
      { kind: 2, k: ["requests"], v: [{ response: [skillTool({ isComplete: false, completedAt: undefined })] }] },
      { kind: 1, k: ["requests", 0, "response", 0, "completedAt"], v: 362 },
      { kind: 1, k: ["requests", 0, "response", 0, "isComplete"], v: true }
    );
    const result = parseVSCodeChat(input, "fallback");
    assert.strictEqual(result.entries.length, 1);
    assert.strictEqual(result.entries[0].durationMs, 262);
    assert.strictEqual(result.entries[0].status, "succeeded");
    assert.strictEqual(result.entries[0].skill, "testing");
    assert.strictEqual(result.entries[0].invocation, "implicit");
    const snapshot = { kind: 0, v: replayChat(input).state };
    assert.strictEqual(parseVSCodeChat(`${input}\n${jsonl(snapshot)}`, "fallback").entries.length, 1);
  });

  test("unmarked reads and non-skill prompt attachments are not invocations", () => {
    const result = parseVSCodeChat(
      jsonl({
        kind: 0,
        v: {
          requests: [
            {
              message: { text: "/review", parts: [{ kind: "prompt", name: "review" }] },
              variableData: {
                variables: [
                  {
                    kind: "promptFile",
                    name: "prompt:review.prompt.md",
                    value: { scheme: "file", path: "/prompts/review.prompt.md" },
                  },
                ],
              },
              response: [
                skillTool({
                  toolId: "copilot_readFile",
                  invocationMessage: { uris: { a: { scheme: "file", path: "/skills/testing/SKILL.md" } } },
                }),
              ],
            },
          ],
        },
      }),
      "s"
    );
    assert.deepStrictEqual(result.entries, []);
  });

  test("failed, denied and unfinished tools never become successful fallbacks", () => {
    const result = parseVSCodeChat(
      jsonl({
        kind: 0,
        v: {
          sessionId: "chat",
          requests: [
            {
              response: [
                skillTool({
                  toolCallId: "failed",
                  resultError: "PRIVATE",
                  invocationMessage: { value: "Loading skill: untrusted" },
                }),
              ],
            },
            { response: [skillTool({ toolCallId: "denied", isConfirmed: { type: 0 } })] },
            { response: [skillTool({ toolCallId: "unfinished", isComplete: false, completedAt: undefined })] },
          ],
        },
      }),
      "s"
    );
    assert.deepStrictEqual(
      result.entries.map((e) => e.status),
      ["failed", "failed", "unknown"]
    );
    assert.strictEqual(result.entries[0].skill, "Unknown skill");
    assert.strictEqual(result.entries[2].durationMs, undefined);
    assert.ok(!JSON.stringify(result.entries).includes("PRIVATE"));
  });

  test("untyped links do not establish skill identity and negative intervals remain unknown", () => {
    const entry = parseVSCodeChat(
      chat([
        skillTool({
          completedAt: 99,
          invocationMessage: {
            uris: {
              a: { scheme: "file", path: "/skills/unproven/SKILL.md" },
            },
          },
        }),
      ]),
      "s"
    ).entries[0];
    assert.strictEqual(entry.skill, "Unknown skill");
    assert.strictEqual(entry.durationMs, undefined);
  });

  test("rejects prototype mutation paths and reports malformed/truncated records", () => {
    const result = replayChat(
      jsonl(
        { kind: 0, v: { requests: [] } },
        { kind: 1, k: ["__proto__", "polluted"], v: true },
        { kind: 1, k: ["constructor", "prototype", "polluted"], v: true }
      ) + '\n{"kind":'
    );
    assert.strictEqual(result.malformed, 3);
    assert.strictEqual(({} as any).polluted, undefined);
  });

  test("rejects mutations that would create unbounded sparse arrays", () => {
    const result = replayChat(
      jsonl(
        { kind: 0, v: { requests: [] } },
        { kind: 1, k: ["requests", "length"], v: 4294967294 },
        { kind: 1, k: ["requests", 4294967293], v: {} }
      )
    );
    assert.strictEqual(result.malformed, 2);
    assert.strictEqual(result.state.requests.length, 0);
  });

  test("centralized UI replies ignore stale requests and preserve the last snapshot on errors", () => {
    const snapshot = { entries: [], statistics: [], total: 0, page: 1, pageSize: 25, scannedFiles: 0, issues: [] };
    const pending = { ...initialAppState, skillsUsage: { query: {}, loading: true, requestId: "current", snapshot } };
    assert.strictEqual(applySkillsUsageMessage(pending, { command: "skillsUsageUpdate", requestId: "old", snapshot }), pending);
    const failed = applySkillsUsageMessage(pending, { command: "skillsUsageError", requestId: "current", error: "Retry" });
    assert.strictEqual(failed.skillsUsage.snapshot, snapshot);
    assert.strictEqual(failed.skillsUsage.loading, false);
    assert.strictEqual(failed.skillsUsage.error, "Retry");
    const recovered = applySkillsUsageMessage(failed, { command: "skillsUsageUpdate", requestId: "current", snapshot });
    assert.strictEqual(recovered.skillsUsage.error, undefined);
  });

  test("date/project/PR/commit/source filters precede pagination and aggregation", () => {
    const entries: SkillUsage[] = Array.from({ length: 30 }, (_, i) => ({
      id: `${i}`,
      sessionId: "s",
      skill: "testing",
      source: "cli",
      evidence: "skill tool",
      invocation: "explicit",
      timestamp: Date.parse("2026-11-29T12:00:00Z") + i,
      status: "succeeded",
      durationMs: i,
      folder: "C:\\project",
      project: "owner/repo",
      pullRequest: "https://github.com/o/r/pull/42",
      headCommit: "abcdef",
    }));
    entries.push({ ...entries[0], id: "unknown-date", timestamp: undefined });
    const result = querySkillUsage(entries, {
      from: "2026-11-29",
      to: "2026-11-29",
      project: "PROJECT",
      pullRequest: "/42",
      commit: "abc",
      source: "cli",
      page: 2,
    });
    assert.strictEqual(result.total, 30);
    assert.strictEqual(result.entries.length, 5);
    assert.strictEqual(result.statistics[0].count, 30);
    assert.strictEqual(result.statistics[0].averageDurationMs, 14.5);
    assert.strictEqual(querySkillUsage(entries, { from: "2026-11-30" }).total, 0);
    assert.strictEqual(querySkillUsage(entries, { pullRequest: "unproven" }).total, 0);
    assert.strictEqual(querySkillUsage(entries, { page: 100 }).page, 2);
    assert.strictEqual(querySkillUsage(entries, {}).total, 31);
    assert.strictEqual(querySkillUsage([...entries, entries[0]], {}).total, 31);
  });
});

suite("Unit: skills usage read-only discovery", () => {
  let root: string;
  setup(async () => {
    root = await fs.mkdtemp(path.resolve(__dirname, "..", "..", "..", ".skills-usage-test-"));
  });
  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };

  test("discovers custom roots, profiles, empty windows and reloads changed/truncated histories", async () => {
    const cli = path.join(root, "copilot", "session-state", "s", "events.jsonl");
    const data = path.join(root, "code");
    await write(cli, jsonl(event("skill.invoked", { name: "native", trigger: "user-invoked" }, 100, "native")));
    await write(path.join(path.dirname(cli), "workspace.yaml"), "last_client_name: copilot-cli\ncwd: C:\\example\n");
    const workspace = path.join(data, "User", "profiles", "profile-a", "workspaceStorage", "hash");
    await write(path.join(workspace, "workspace.json"), JSON.stringify({ folder: pathToFileURL(root).href }));
    const history = chat([skillTool()]);
    await write(path.join(workspace, "chatSessions", "s.jsonl"), history);
    await write(path.join(data, "User", "globalStorage", "emptyWindowChatSessions", "s.jsonl"), history);
    const service = new SkillsUsageService(
      () => ({
        copilotHomes: [path.join(root, "copilot")],
        userDataRoots: [data, data],
        activeUserRoot: path.join(data, "User"),
      }),
      { warn: () => undefined }
    );
    const first = await service.query({});
    assert.strictEqual(first.total, 2);
    assert.strictEqual(first.entries.find((e) => e.skill === "native")?.source, "cli");
    assert.strictEqual(first.entries.find((e) => e.skill === "testing")?.durationMs, 262);
    assert.strictEqual(
      await fs.readFile(cli, "utf8"),
      jsonl(event("skill.invoked", { name: "native", trigger: "user-invoked" }, 100, "native"))
    );
    await fs.writeFile(cli, jsonl(event("skill.invoked", { name: "replacement" }, 200, "replacement")));
    const next = await service.query({});
    assert.strictEqual(next.total, 2);
    assert.ok(next.entries.some((e) => e.skill === "replacement"));
    assert.ok(!next.entries.some((e) => e.skill === "native"));
    await fs.appendFile(cli, "\n" + jsonl(event("skill.invoked", { name: "appended" }, 300, "appended")));
    assert.strictEqual((await service.query({})).total, 3);
    const otherWindow = new SkillsUsageService(
      () => ({
        copilotHomes: [path.join(root, "copilot")],
        userDataRoots: [data],
      }),
      { warn: () => undefined }
    );
    const concurrent = await Promise.all([service.query({}), otherWindow.query({})]);
    assert.deepStrictEqual(concurrent[0].entries, concurrent[1].entries);
  });

  test("surfaces partial formats and skips oversized files without disclosing paths or contents", async () => {
    const directory = path.join(root, "copilot", "session-state");
    await write(path.join(directory, "bad", "events.jsonl"), '{"broken":');
    await write(path.join(directory, "large", "events.jsonl"), "");
    const handle = await fs.open(path.join(directory, "large", "events.jsonl"), "r+");
    await handle.truncate(16 * 1024 * 1024 + 1);
    await handle.close();
    const warnings: string[] = [];
    const service = new SkillsUsageService(() => ({ copilotHomes: [path.join(root, "copilot")], userDataRoots: [] }), {
      warn: (message) => warnings.push(message),
    });
    const snapshot = await service.query({});
    assert.strictEqual(snapshot.total, 0);
    assert.ok(snapshot.issues.some((i) => i.includes("malformed")));
    assert.ok(snapshot.issues.some((i) => i.includes("budget")));
    assert.ok(!JSON.stringify(warnings).includes(root));
    assert.ok(!JSON.stringify(snapshot).includes(root));
  });

  test("remote hosts return an explicit coverage limitation without scanning", async () => {
    const service = new SkillsUsageService(() => ({ copilotHomes: [], userDataRoots: [], remote: true }), {
      warn: () => undefined,
    });
    const result = await service.query({});
    assert.strictEqual(result.scannedFiles, 0);
    assert.ok(result.issues[0].includes("remote extension host"));
  });
});

suite("Unit: VS Code skill loads per request", () => {
  const link = (name: string): object => ({
    uris: {
      [`file:///skills/${name}/SKILL.md?vscodeLinkType%3Dskill`]: {
        scheme: "file",
        path: `/skills/${name}/SKILL.md`,
        query: "vscodeLinkType=skill",
      },
    },
  });
  const read = (name: string, callId: string, extra: object = {}): object =>
    skillTool({ toolId: "copilot_readFile", toolCallId: callId, invocationMessage: link(name), ...extra });
  const attachment = (name: string): object => ({
    kind: "promptFile",
    name: "prompt:SKILL.md",
    automaticallyAdded: true,
    value: { $mid: 1, scheme: "file", path: `/skills/${name}/SKILL.md` },
  });
  const request = (extra: object): object => ({
    requestId: "r1",
    timestamp: 50,
    message: { text: "PRIVATE PROMPT", parts: [{ kind: "text", text: "PRIVATE PROMPT" }] },
    variableData: { variables: [] },
    response: [],
    ...extra,
  });
  const slash = { message: { text: "/testing PRIVATE", parts: [{ kind: "prompt", name: "testing" }, { kind: "text" }] } };
  const session = (requests: object[], extra: object = {}): string =>
    jsonl({ kind: 0, v: { sessionId: "chat", requests, ...extra } });

  test("typed /skill attachment is one explicit load", () => {
    const { entries } = parseVSCodeChat(
      session([request({ ...slash, variableData: { variables: [attachment("testing")] } })]),
      "s"
    );
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].id, "skill:chat:r1:testing");
    assert.strictEqual(entries[0].skill, "testing");
    assert.strictEqual(entries[0].invocation, "explicit");
    assert.strictEqual(entries[0].evidence, "skill attachment");
    assert.strictEqual(entries[0].timestamp, 50);
    assert.strictEqual(entries[0].source, "vscode");
  });

  test("SKILL.md attachment without a slash prompt part is implicit", () => {
    const { entries } = parseVSCodeChat(session([request({ variableData: { variables: [attachment("testing")] } })]), "s");
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].invocation, "implicit");
    assert.strictEqual(entries[0].evidence, "skill attachment");
  });

  test("string attachment values are recognised", () => {
    const { entries } = parseVSCodeChat(
      session([
        request({
          ...slash,
          variableData: {
            variables: [{ kind: "promptFile", name: "prompt:SKILL.md", value: "file:///skills/testing/SKILL.md" }],
          },
        }),
      ]),
      "s"
    );
    assert.deepStrictEqual(
      entries.map((e) => [e.skill, e.invocation]),
      [["testing", "explicit"]]
    );
  });

  test("skill-marked readFile is an implicit load", () => {
    const { entries } = parseVSCodeChat(session([request({ response: [read("testing", "a")] })]), "s");
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].id, "skill:chat:r1:testing");
    assert.strictEqual(entries[0].invocation, "implicit");
    assert.strictEqual(entries[0].evidence, "skill read");
    assert.strictEqual(entries[0].status, "succeeded");
    assert.strictEqual(entries[0].durationMs, 262);
    assert.strictEqual(entries[0].timestamp, 100);
  });

  test("skill tool with a skill link is implicit", () => {
    const { entries } = parseVSCodeChat(session([request({ response: [skillTool()] })]), "s");
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].invocation, "implicit");
    assert.strictEqual(entries[0].evidence, "skill tool");
  });

  test("attachment and read of the same skill in one request merge", () => {
    const { entries } = parseVSCodeChat(
      session([request({ ...slash, variableData: { variables: [attachment("testing")] }, response: [read("testing", "a")] })]),
      "s"
    );
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].invocation, "explicit");
    assert.strictEqual(entries[0].evidence, "skill attachment");
    assert.strictEqual(entries[0].timestamp, 50);
    assert.strictEqual(entries[0].status, "succeeded");
  });

  test("several reads of one skill without attachment are one implicit load", () => {
    const { entries } = parseVSCodeChat(
      session([
        request({
          response: [
            read("testing", "a", { startedAt: 100, completedAt: 150 }),
            read("testing", "b", { startedAt: 200, completedAt: 250 }),
            read("testing", "c", { startedAt: 300, completedAt: 400 }),
          ],
        }),
      ]),
      "s"
    );
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].invocation, "implicit");
    assert.strictEqual(entries[0].durationMs, 300);
    assert.strictEqual(entries[0].timestamp, 100);
  });

  test("skill tool and read of the same skill merge", () => {
    const { entries } = parseVSCodeChat(session([request({ response: [skillTool(), read("testing", "a")] })]), "s");
    assert.strictEqual(entries.length, 1);
    assert.strictEqual(entries[0].evidence, "skill tool");
  });

  test("a read of another skill in the same request stays distinct", () => {
    const { entries } = parseVSCodeChat(session([request({ response: [read("testing", "a"), read("debugging", "b")] })]), "s");
    assert.deepStrictEqual(entries.map((e) => e.id).sort(), ["skill:chat:r1:debugging", "skill:chat:r1:testing"]);
  });

  test("the same skill in two requests gives two loads", () => {
    const { entries } = parseVSCodeChat(
      session([request({ response: [read("testing", "a")] }), request({ requestId: "r2", response: [read("testing", "b")] })]),
      "s"
    );
    assert.deepStrictEqual(
      entries.map((e) => e.id),
      ["skill:chat:r1:testing", "skill:chat:r2:testing"]
    );
  });

  test("merged status: failed only when no trace succeeded", () => {
    const status = (response: object[]): string => parseVSCodeChat(session([request({ response })]), "s").entries[0].status;
    assert.strictEqual(status([read("testing", "a", { resultError: "PRIVATE" }), read("testing", "b")]), "succeeded");
    assert.strictEqual(
      status([read("testing", "a", { resultError: "PRIVATE" }), read("testing", "b", { isConfirmed: { type: 0 } })]),
      "failed"
    );
    assert.strictEqual(status([read("testing", "a", { isComplete: false, completedAt: undefined })]), "unknown");
  });

  test("session metadata exposes title and start time but entries never carry the title", () => {
    const title = "SENTINEL-TITLE-7f3a";
    const parsed = parseVSCodeChat(
      session([request({ response: [read("testing", "a")] })], { customTitle: title, creationDate: 5 }),
      "fallback"
    );
    assert.deepStrictEqual(parsed.session, { id: "chat", title, startedAt: 5 });
    assert.ok(!JSON.stringify(parsed.entries).includes(title));
    assert.ok(!JSON.stringify(parsed.entries).includes("PRIVATE"));
    const cli = parseCopilotEvents(
      jsonl(
        event("session.start", { sessionId: "s" }, 7),
        event("skill.invoked", { name: "x", trigger: "user-invoked" }, 9, "n")
      ),
      "fallback",
      { name: title }
    );
    assert.deepStrictEqual(cli.session, { id: "s", title, startedAt: 7 });
    assert.ok(!JSON.stringify(cli.entries).includes(title));
  });

  test("replays splice mutations that carry a start index", () => {
    const result = replayChat(
      jsonl(
        { kind: 0, v: { requests: [{ a: 1 }, { a: 2 }], pendingRequests: [{ p: 1 }] } },
        { kind: 2, k: ["pendingRequests"], i: 0 },
        { kind: 2, k: ["requests"], v: [{ a: 3 }], i: 1 }
      )
    );
    assert.strictEqual(result.malformed, 0);
    assert.deepStrictEqual(result.state.pendingRequests, []);
    assert.deepStrictEqual(result.state.requests, [{ a: 1 }, { a: 3 }]);
  });
});

suite("Unit: session file discovery for watchers", () => {
  let root: string;
  setup(async () => {
    root = await fs.mkdtemp(path.resolve(__dirname, "..", "..", "..", ".skills-usage-test-"));
  });
  teardown(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };

  test("discoverSessionFiles returns watch targets for copilot homes, profiles and empty windows", async () => {
    const data = path.join(root, "code");
    await fs.mkdir(path.join(data, "User", "profiles", "profile-a"), { recursive: true });
    const { watchTargets } = await discoverSessionFiles(
      { copilotHomes: [path.join(root, "copilot")], userDataRoots: [data], activeUserRoot: path.join(data, "User") },
      () => undefined
    );
    const profile = path.join(data, "User", "profiles", "profile-a");
    assert.deepStrictEqual(
      [...watchTargets].sort((a, b) => a.base.localeCompare(b.base)),
      [
        { base: path.join(root, "copilot", "session-state"), pattern: "*/events.jsonl" },
        { base: path.join(data, "User", "globalStorage", "emptyWindowChatSessions"), pattern: "*.{jsonl,json}" },
        { base: path.join(profile, "globalStorage", "emptyWindowChatSessions"), pattern: "*.{jsonl,json}" },
        { base: path.join(profile, "workspaceStorage"), pattern: "*/chatSessions/*.{jsonl,json}" },
        { base: path.join(data, "User", "workspaceStorage"), pattern: "*/chatSessions/*.{jsonl,json}" },
      ].sort((a, b) => a.base.localeCompare(b.base))
    );
  });

  test("candidateFromPath recognises CLI, workspace and empty-window files", async () => {
    const data = path.join(root, "code");
    const workspace = path.join(data, "User", "workspaceStorage", "hash");
    await write(path.join(workspace, "workspace.json"), JSON.stringify({ folder: pathToFileURL(root).href }));
    const roots = { copilotHomes: [path.join(root, "copilot")], userDataRoots: [data] };
    const { watchTargets } = await discoverSessionFiles(roots, () => undefined);
    const cliFile = path.join(root, "copilot", "session-state", "s", "events.jsonl");
    assert.deepStrictEqual(await candidateFromPath(cliFile, watchTargets), {
      file: cliFile,
      kind: "copilot",
      metadata: path.join(root, "copilot", "session-state", "s", "workspace.yaml"),
    });
    const chatFile = path.join(workspace, "chatSessions", "c.jsonl");
    const chat = await candidateFromPath(chatFile, watchTargets);
    assert.strictEqual(chat?.kind, "vscode");
    assert.strictEqual(chat?.folder, root);
    const empty = path.join(data, "User", "globalStorage", "emptyWindowChatSessions", "e.json");
    assert.deepStrictEqual(await candidateFromPath(empty, watchTargets), { file: empty, kind: "vscode" });
    assert.strictEqual(
      await candidateFromPath(path.join(root, "copilot", "session-state", "s", "workspace.yaml"), watchTargets),
      undefined
    );
    assert.strictEqual(await candidateFromPath(path.join(root, "elsewhere", "events.jsonl"), watchTargets), undefined);
    assert.strictEqual(await candidateFromPath(path.join(workspace, "other", "c.jsonl"), watchTargets), undefined);
  });
});
