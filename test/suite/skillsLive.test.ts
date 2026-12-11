import * as assert from "assert";
import * as sinon from "sinon";
import { promises as fs } from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { PassScheduler } from "../../src/features/skills-usage/passScheduler";
import { ACTIVE_WINDOW_MS, LiveFeed } from "../../src/features/skills-usage/liveFeed";
import { SkillUsage } from "../../src/features/skills-usage/models";
import { ParsedUsage } from "../../src/features/skills-usage/parsers";
import { WatchTarget } from "../../src/features/skills-usage/sessionFiles";
import { initialAppState } from "../../src/features/panel-ui/webview/types/appState";
import {
  LIVE_FEED_LIMIT,
  applySkillsLiveMessage,
  filterLiveEntries,
  sessionLabel,
} from "../../src/features/panel-ui/webview/utils/skillsLiveState";
import { FileWatcherLike, SkillsLiveService, SkillsLiveUpdate } from "../../src/features/skills-usage/skillsLiveService";

suite("Unit: live skills pass scheduler", () => {
  let clock: sinon.SinonFakeTimers;
  setup(() => {
    clock = sinon.useFakeTimers({ now: 0, shouldClearNativeTimers: true });
  });
  teardown(() => {
    clock.restore();
  });

  test("a burst of 50 requests in 300 ms gives one immediate pass and one grouped pass", async () => {
    let passes = 0;
    const scheduler = new PassScheduler(async () => {
      passes++;
    });
    for (let i = 0; i < 50; i++) {
      scheduler.request();
      await clock.tickAsync(6);
    }
    assert.strictEqual(passes, 1);
    await clock.tickAsync(1000);
    assert.strictEqual(passes, 2);
    await clock.tickAsync(5000);
    assert.strictEqual(passes, 2);
    scheduler.dispose();
  });

  test("never more than one pass per second under continuous requests", async () => {
    const starts: number[] = [];
    const scheduler = new PassScheduler(async () => {
      starts.push(Date.now());
    });
    for (let t = 0; t < 30000; t += 50) {
      scheduler.request();
      await clock.tickAsync(50);
    }
    await clock.tickAsync(2000);
    assert.ok(starts.length <= 31, `${starts.length} passes`);
    assert.ok(starts.length >= 30, `${starts.length} passes`);
    for (let i = 1; i < starts.length; i++) {
      assert.ok(starts[i] - starts[i - 1] >= 1000, `gap ${starts[i] - starts[i - 1]} ms`);
    }
    scheduler.dispose();
  });

  test("passes never overlap", async () => {
    let running = 0;
    let maxRunning = 0;
    const starts: number[] = [];
    const scheduler = new PassScheduler(async () => {
      starts.push(Date.now());
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      running--;
    });
    scheduler.request();
    await clock.tickAsync(100);
    scheduler.request();
    await clock.tickAsync(400);
    scheduler.request();
    await clock.tickAsync(6000);
    assert.deepStrictEqual(starts, [0, 3500]);
    assert.strictEqual(maxRunning, 1);
    scheduler.dispose();
  });

  test("a calm request after the interval runs immediately", async () => {
    let passes = 0;
    const scheduler = new PassScheduler(async () => {
      passes++;
    });
    scheduler.request();
    await clock.tickAsync(1500);
    scheduler.request();
    await clock.tickAsync(0);
    assert.strictEqual(passes, 2);
    scheduler.dispose();
  });

  test("dispose cancels the pending pass", async () => {
    let passes = 0;
    const scheduler = new PassScheduler(async () => {
      passes++;
    });
    scheduler.request();
    await clock.tickAsync(10);
    scheduler.request();
    scheduler.dispose();
    await clock.tickAsync(2000);
    scheduler.request();
    await clock.tickAsync(2000);
    assert.strictEqual(passes, 1);
  });

  test("a rejected pass does not stop later passes", async () => {
    let passes = 0;
    const scheduler = new PassScheduler(async () => {
      passes++;
      if (passes === 1) {
        throw new Error("read failed");
      }
    });
    scheduler.request();
    await clock.tickAsync(1500);
    scheduler.request();
    await clock.tickAsync(0);
    assert.strictEqual(passes, 2);
    scheduler.dispose();
  });
});

suite("Unit: live skills feed", () => {
  const usage = (id: string, extra: Partial<SkillUsage> = {}): SkillUsage => ({
    id,
    sessionId: "s1",
    skill: "testing",
    source: "vscode",
    evidence: "skill read",
    invocation: "implicit",
    status: "unknown",
    timestamp: 100,
    ...extra,
  });
  const parsed = (entries: SkillUsage[], session: ParsedUsage["session"] = { id: "s1" }): ParsedUsage => ({
    entries,
    malformed: 0,
    session,
  });
  const info = (mtimeMs: number): { source: "vscode"; folder: string; mtimeMs: number } => ({
    source: "vscode",
    folder: "C:\\work\\project-a",
    mtimeMs,
  });

  test("a new id is added, a changed status/invocation/duration is updated, an unchanged entry is not re-emitted", () => {
    const feed = new LiveFeed();
    const first = feed.applyFile("a.jsonl", parsed([usage("x")]), info(1000));
    assert.deepStrictEqual(
      first.added.map((e) => e.id),
      ["x"]
    );
    assert.deepStrictEqual(first.updated, []);
    const same = feed.applyFile("a.jsonl", parsed([usage("x")]), info(2000));
    assert.deepStrictEqual(same, { added: [], updated: [] });
    const failed = feed.applyFile("a.jsonl", parsed([usage("x", { status: "failed" })]), info(3000));
    assert.deepStrictEqual(
      failed.updated.map((e) => e.status),
      ["failed"]
    );
    const explicit = feed.applyFile("a.jsonl", parsed([usage("x", { status: "failed", invocation: "explicit" })]), info(3000));
    assert.strictEqual(explicit.updated.length, 1);
    const measured = feed.applyFile(
      "a.jsonl",
      parsed([usage("x", { status: "failed", invocation: "explicit", durationMs: 5 })]),
      info(3000)
    );
    assert.strictEqual(measured.updated.length, 1);
    assert.strictEqual(feed.entries().length, 1);
  });

  test("the same session copied in two files emits each load once", () => {
    const feed = new LiveFeed();
    assert.strictEqual(feed.applyFile("hash-a/s1.jsonl", parsed([usage("x")]), info(1000)).added.length, 1);
    assert.deepStrictEqual(feed.applyFile("hash-b/s1.jsonl", parsed([usage("x")]), info(1000)), { added: [], updated: [] });
    assert.strictEqual(feed.sessions(1000).length, 1);
    assert.strictEqual(feed.entries().length, 1);
  });

  test("duplicate copies never downgrade proven metadata to unknown", () => {
    const feed = new LiveFeed();
    feed.applyFile("a.jsonl", parsed([usage("x", { status: "succeeded" })]), info(3000));
    const unchanged = feed.applyFile("b.jsonl", parsed([usage("x", { status: "unknown" })]), info(4000));
    assert.deepStrictEqual(unchanged, { added: [], updated: [] });
    assert.strictEqual(feed.entries()[0].status, "succeeded");
  });

  test("reconciliation removes files outside the current discovery while retaining entries", () => {
    const feed = new LiveFeed();
    feed.applyFile("keep.jsonl", parsed([usage("keep")]), info(3000));
    feed.applyFile("remove.jsonl", parsed([usage("removed", { sessionId: "s2" })], { id: "s2" }), info(3000));
    feed.reconcileFiles(["keep.jsonl"]);
    assert.strictEqual(feed.isTracked("keep.jsonl"), true);
    assert.strictEqual(feed.isTracked("remove.jsonl"), false);
    assert.deepStrictEqual(
      feed.entries().map((entry) => entry.id),
      ["keep", "removed"]
    );
  });

  test("mixed proven session sources resolve to unknown", () => {
    const feed = new LiveFeed();
    feed.applyFile("cli.jsonl", parsed([usage("x", { source: "cli" })]), { source: "unknown", folder: "project", mtimeMs: 3000 });
    feed.applyFile("vscode.jsonl", parsed([usage("x", { source: "vscode" })], { id: "s1" }), {
      source: "unknown",
      folder: "project",
      mtimeMs: 3000,
    });
    assert.strictEqual(feed.sessions(3000)[0].source, "unknown");
  });

  test("sessions are active up to 30 minutes after their last write", () => {
    const feed = new LiveFeed();
    const now = 10 * ACTIVE_WINDOW_MS;
    feed.applyFile("a.jsonl", parsed([], { id: "recent" }), info(now - ACTIVE_WINDOW_MS));
    feed.applyFile("b.jsonl", parsed([], { id: "stale" }), info(now - ACTIVE_WINDOW_MS - 1));
    const sessions = feed.sessions(now);
    assert.deepStrictEqual(
      sessions.map((s) => [s.id, s.active]),
      [
        ["recent", true],
        ["stale", false],
      ]
    );
    assert.strictEqual(sessions[0].folder, "project-a");
    assert.strictEqual(sessions[0].source, "vscode");
  });

  test("a deleted file stops being tracked and its session becomes inactive while its entries remain", () => {
    const feed = new LiveFeed();
    feed.applyFile("a.jsonl", parsed([usage("x")]), info(1000));
    assert.strictEqual(feed.isTracked("a.jsonl"), true);
    feed.removeFile("a.jsonl");
    assert.strictEqual(feed.isTracked("a.jsonl"), false);
    assert.strictEqual(feed.sessions(1000)[0].active, false);
    assert.deepStrictEqual(
      feed.entries().map((e) => e.id),
      ["x"]
    );
  });

  test("titles are truncated to 80 characters and never copied into entries", () => {
    const feed = new LiveFeed();
    const title = "SENTINEL-" + "t".repeat(100);
    feed.applyFile("a.jsonl", parsed([usage("x")], { id: "s1", title, startedAt: 5 }), info(1000));
    const [session] = feed.sessions(1000);
    assert.strictEqual(session.title, title.slice(0, 80));
    assert.strictEqual(session.startedAt, 5);
    assert.ok(!JSON.stringify(feed.entries()).includes("SENTINEL"));
  });
});

type Listener = (uri: { fsPath: string }) => void;
class FakeWatcher implements FileWatcherLike {
  public disposed = false;
  private readonly _listeners = { create: new Set<Listener>(), change: new Set<Listener>(), delete: new Set<Listener>() };
  constructor(public readonly target: WatchTarget) {}
  public onDidCreate(listener: Listener): { dispose(): void } {
    return this.add("create", listener);
  }
  public onDidChange(listener: Listener): { dispose(): void } {
    return this.add("change", listener);
  }
  public onDidDelete(listener: Listener): { dispose(): void } {
    return this.add("delete", listener);
  }
  public dispose(): void {
    this.disposed = true;
  }
  public fire(kind: "create" | "change" | "delete", fsPath: string): void {
    for (const listener of this._listeners[kind]) {
      listener({ fsPath });
    }
  }
  private add(kind: "create" | "change" | "delete", listener: Listener): { dispose(): void } {
    this._listeners[kind].add(listener);
    return { dispose: () => this._listeners[kind].delete(listener) };
  }
}

suite("Unit: live skills service", () => {
  const SENTINEL = "SENTINEL-PRIVATE-91c2";
  const line = (...values: unknown[]): string => values.map((v) => JSON.stringify(v)).join("\n") + "\n";
  const invoked = (id: string, name: string, timestamp = Date.now()): unknown => ({
    type: "skill.invoked",
    id,
    timestamp: new Date(timestamp).toISOString(),
    data: { name, trigger: "user-invoked", content: SENTINEL },
  });
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  let root: string;
  let watchers: FakeWatcher[];
  let updates: SkillsLiveUpdate[];
  let warnings: string[];
  let service: SkillsLiveService;
  const cliFile = (id: string): string => path.join(root, "copilot", "session-state", id, "events.jsonl");
  const write = async (file: string, content: string): Promise<void> => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };
  const create = (intervalMs = 200, remote = false, activeUserRoot?: string, now: () => number = Date.now): SkillsLiveService => {
    service = new SkillsLiveService(
      () => ({ copilotHomes: [path.join(root, "copilot")], userDataRoots: [path.join(root, "code")], remote, activeUserRoot }),
      { warn: (message) => warnings.push(message) },
      (target) => {
        const watcher = new FakeWatcher(target);
        watchers.push(watcher);
        return watcher;
      },
      now,
      intervalMs
    );
    service.onDidUpdate((update) => updates.push(update));
    return service;
  };
  const fire = (kind: "create" | "change" | "delete", file: string): void => {
    for (const watcher of watchers.filter((w) => !w.disposed)) {
      watcher.fire(kind, file);
    }
  };
  const waitForUpdates = async (count: number, timeoutMs = 3000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (updates.length < count && Date.now() < deadline) {
      await sleep(20);
    }
    assert.ok(updates.length >= count, `expected ${count} updates, got ${updates.length}`);
  };

  setup(async () => {
    root = await fs.mkdtemp(path.resolve(__dirname, "..", "..", "..", ".skills-live-test-"));
    watchers = [];
    updates = [];
    warnings = [];
  });
  teardown(async () => {
    service?.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });

  test("start reads only sessions written in the last 30 minutes and emits one reset update", async () => {
    await write(cliFile("recent"), line(invoked("a", "fresh")));
    await write(cliFile("old"), line(invoked("b", "stale")));
    const old = new Date(Date.now() - ACTIVE_WINDOW_MS - 60000);
    await fs.utimes(cliFile("old"), old, old);
    create();
    await service.start();
    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0].reset, true);
    assert.deepStrictEqual(
      updates[0].added.map((e) => e.skill),
      ["fresh"]
    );
    assert.deepStrictEqual(
      updates[0].sessions.map((s) => [s.id, s.source, s.active]),
      [["recent", "unknown", true]]
    );
    assert.strictEqual(watchers.length, 3);
  });

  test("watcher changes are batched into at most one update per second", async () => {
    await write(cliFile("a"), line(invoked("a1", "alpha")));
    await write(cliFile("b"), line(invoked("b1", "beta")));
    create(500);
    await service.start();
    updates = [];
    await fs.appendFile(cliFile("a"), line(invoked("a2", "alpha-2")));
    for (let i = 0; i < 20; i++) {
      fire("change", i % 2 ? cliFile("a") : cliFile("b"));
      await sleep(10);
    }
    await sleep(1200);
    assert.strictEqual(updates.length, 2);
    assert.ok(updates.every((u) => !u.reset));
    assert.ok(updates.flatMap((u) => u.added).some((e) => e.skill === "alpha-2"));
    assert.strictEqual(updates.flatMap((u) => u.added).length, 1);
  });

  test("an unknown file reported by the watcher becomes a tracked session", async () => {
    create();
    await service.start();
    await write(cliFile("new"), line(invoked("n1", "newcomer")));
    fire("create", cliFile("new"));
    await waitForUpdates(2);
    assert.deepStrictEqual(
      updates[1].added.map((e) => e.skill),
      ["newcomer"]
    );
    assert.deepStrictEqual(
      updates[1].sessions.map((s) => s.id),
      ["new"]
    );
  });

  test("a VS Code chat file reported by the watcher is parsed with its workspace folder", async () => {
    const workspace = path.join(root, "code", "User", "workspaceStorage", "hash");
    await write(path.join(workspace, "workspace.json"), JSON.stringify({ folder: pathToFileURL(path.join(root, "proj")).href }));
    create();
    await service.start();
    const chat = path.join(workspace, "chatSessions", "c1.jsonl");
    await write(
      chat,
      line({
        kind: 0,
        v: {
          sessionId: "c1",
          requests: [
            {
              requestId: "r1",
              timestamp: Date.now(),
              message: { text: "/testing", parts: [{ kind: "prompt", name: "testing" }] },
              variableData: { variables: [{ kind: "promptFile", value: { scheme: "file", path: "/skills/testing/SKILL.md" } }] },
              response: [],
            },
          ],
        },
      })
    );
    fire("change", chat);
    await waitForUpdates(2);
    assert.deepStrictEqual(
      updates[1].added.map((e) => [e.skill, e.invocation]),
      [["testing", "explicit"]]
    );
    assert.deepStrictEqual(
      updates[1].sessions.map((s) => [s.source, s.folder]),
      [["vscode", "proj"]]
    );
  });

  test("a truncated last line is tolerated and completed on the next pass", async () => {
    create();
    await service.start();
    const complete = JSON.stringify(invoked("t2", "second"));
    await write(cliFile("t"), line(invoked("t1", "first")) + complete.slice(0, 20));
    fire("change", cliFile("t"));
    await waitForUpdates(2);
    assert.deepStrictEqual(
      updates[1].added.map((e) => e.skill),
      ["first"]
    );
    await fs.writeFile(cliFile("t"), line(invoked("t1", "first")) + complete + "\n");
    fire("change", cliFile("t"));
    await waitForUpdates(3);
    assert.deepStrictEqual(
      updates[2].added.map((e) => e.skill),
      ["second"]
    );
    assert.deepStrictEqual(updates[2].issues, []);
  });

  test("a file over 16 MiB is never read and reported once", async () => {
    await write(cliFile("big"), "");
    const handle = await fs.open(cliFile("big"), "r+");
    await handle.truncate(16 * 1024 * 1024 + 1);
    await handle.close();
    create();
    await service.start();
    fire("change", cliFile("big"));
    await waitForUpdates(2);
    fire("change", cliFile("big"));
    await waitForUpdates(3);
    const issues = updates[2].issues;
    assert.strictEqual(issues.filter((i) => i.includes("16 MiB")).length, 1);
    assert.ok(!JSON.stringify(updates).includes(root));
    assert.ok(!JSON.stringify(warnings).includes(root));
  });

  test("stop during a pass sends nothing afterwards and disposes every watcher", async () => {
    await write(cliFile("s"), line(invoked("s1", "one")));
    create();
    await service.start();
    await fs.appendFile(cliFile("s"), line(invoked("s2", "two")));
    fire("change", cliFile("s"));
    service.stop();
    const count = updates.length;
    await sleep(600);
    assert.strictEqual(updates.length, count);
    assert.ok(watchers.length > 0 && watchers.every((w) => w.disposed));
  });

  test("watchers exist only between start and stop", async () => {
    create();
    assert.strictEqual(watchers.length, 0);
    await service.start();
    assert.ok(watchers.length > 0);
    service.stop();
    assert.ok(watchers.every((w) => w.disposed));
  });

  test("a restart resends the whole known feed as a reset", async () => {
    await write(cliFile("r"), line(invoked("r1", "kept")));
    create();
    await service.start();
    service.stop();
    updates = [];
    await service.start();
    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0].reset, true);
    assert.deepStrictEqual(
      updates[0].added.map((e) => e.skill),
      ["kept"]
    );
  });

  test("a User folder spelled with another drive-letter case is followed once and goes inactive on delete", async function () {
    if (process.platform !== "win32") {
      this.skip();
    }
    const user = path.join(root, "code", "User");
    const flipped = (user[0] === user[0].toUpperCase() ? user[0].toLowerCase() : user[0].toUpperCase()) + user.slice(1);
    const chat = path.join(user, "globalStorage", "emptyWindowChatSessions", "w.jsonl");
    await write(
      chat,
      line({
        kind: 0,
        v: {
          sessionId: "w",
          requests: [
            {
              requestId: "r",
              response: [
                {
                  kind: "toolInvocationSerialized",
                  toolId: "skill",
                  toolCallId: "t",
                  isComplete: true,
                  invocationMessage: {
                    uris: { u: { scheme: "file", path: "/skills/once/SKILL.md", query: "vscodeLinkType=skill" } },
                  },
                },
              ],
            },
          ],
        },
      })
    );
    create(200, false, flipped);
    await service.start();
    assert.strictEqual(watchers.length, 3);
    assert.deepStrictEqual(
      updates[0].sessions.map((s) => [s.id, s.active]),
      [["w", true]]
    );
    await fs.rm(chat);
    fire("delete", flipped.slice(0, 1) + chat.slice(1));
    await waitForUpdates(2);
    assert.deepStrictEqual(
      updates[1].sessions.map((s) => [s.id, s.active]),
      [["w", false]]
    );
  });

  test("remote hosts get an explicit limitation and no watcher", async () => {
    create(200, true);
    await service.start();
    assert.strictEqual(watchers.length, 0);
    assert.ok(updates[0].issues[0].includes("remote extension host"));
  });

  test("privacy: sentinel text never reaches entries or logs", async () => {
    await write(
      cliFile("p"),
      line(
        { type: "session.start", data: { sessionId: "p", context: { cwd: path.join(root, "proj") } } },
        {
          type: "tool.execution_start",
          id: "e1",
          timestamp: new Date().toISOString(),
          data: { toolCallId: "c1", toolName: "skill", arguments: { skill: "secretive", prompt: SENTINEL } },
        },
        {
          type: "tool.execution_complete",
          id: "e2",
          timestamp: new Date().toISOString(),
          data: { toolCallId: "c1", success: false, error: SENTINEL, result: SENTINEL },
        }
      )
    );
    await write(path.join(path.dirname(cliFile("p")), "workspace.yaml"), `name: ${SENTINEL}\n`);
    const chat = path.join(root, "code", "User", "globalStorage", "emptyWindowChatSessions", "v.jsonl");
    await write(
      chat,
      line({
        kind: 0,
        v: {
          sessionId: "v",
          customTitle: SENTINEL,
          requests: [
            {
              requestId: "r",
              message: { text: SENTINEL, parts: [{ kind: "text", text: SENTINEL }] },
              response: [
                {
                  kind: "toolInvocationSerialized",
                  toolId: "copilot_readFile",
                  toolCallId: "t",
                  resultError: SENTINEL,
                  resultDetails: { output: SENTINEL },
                  invocationMessage: {
                    value: SENTINEL,
                    uris: { u: { scheme: "file", path: "/skills/quiet/SKILL.md", query: "vscodeLinkType=skill" } },
                  },
                },
              ],
            },
          ],
        },
      })
    );
    create();
    await service.start();
    fire("change", cliFile("p"));
    await waitForUpdates(2);
    const entries = updates.flatMap((u) => [...u.added, ...u.updated]);
    assert.deepStrictEqual(entries.map((e) => e.skill).sort(), ["quiet", "secretive"]);
    assert.ok(!JSON.stringify(entries).includes(SENTINEL));
    assert.ok(!JSON.stringify(updates.map((u) => u.issues)).includes(SENTINEL));
    assert.ok(!JSON.stringify(warnings).includes(SENTINEL));
    assert.ok(updates[0].sessions.some((s) => s.title === SENTINEL));
  });
});

suite("Unit: live skills webview state", () => {
  const entry = (id: string, timestamp?: number, extra: Partial<SkillUsage> = {}): SkillUsage => ({
    id,
    sessionId: "s1",
    skill: id,
    source: "cli",
    evidence: "skill.invoked",
    invocation: "explicit",
    status: "unknown",
    timestamp,
    ...extra,
  });
  const message = (extra: Partial<SkillsLiveUpdate>): { command: "skillsLiveUpdate" } & SkillsLiveUpdate => ({
    command: "skillsLiveUpdate",
    reset: false,
    added: [],
    updated: [],
    sessions: [],
    issues: [],
    ...extra,
  });
  const session = (id: string, active: boolean, extra: object = {}): SkillsLiveUpdate["sessions"][number] => ({
    id,
    source: "cli",
    lastActivity: 0,
    active,
    ...extra,
  });

  test("reset replaces the feed, newest first", () => {
    const before = applySkillsLiveMessage(initialAppState, message({ reset: true, added: [entry("old", 1)] }));
    const state = applySkillsLiveMessage(
      before,
      message({ reset: true, added: [entry("a", 10), entry("b", 30), entry("c", undefined), entry("d", 20)], issues: ["x"] })
    );
    assert.deepStrictEqual(
      state.skillsLive.entries.map((e) => e.id),
      ["b", "d", "a", "c"]
    );
    assert.deepStrictEqual(state.skillsLive.issues, ["x"]);
  });

  test("updates replace entries by id and additions are prepended without duplicates", () => {
    let state = applySkillsLiveMessage(initialAppState, message({ reset: true, added: [entry("a", 10)] }));
    state = applySkillsLiveMessage(
      state,
      message({ added: [entry("b", 20), entry("a", 10)], updated: [entry("a", 10, { status: "failed" })] })
    );
    assert.deepStrictEqual(
      state.skillsLive.entries.map((e) => [e.id, e.status]),
      [
        ["b", "unknown"],
        ["a", "failed"],
      ]
    );
  });

  test("the feed is capped at 500 entries, dropping the oldest", () => {
    const many = Array.from({ length: LIVE_FEED_LIMIT + 10 }, (_, i) => entry(`e${i}`, i));
    const state = applySkillsLiveMessage(initialAppState, message({ reset: true, added: many }));
    assert.strictEqual(LIVE_FEED_LIMIT, 500);
    assert.strictEqual(state.skillsLive.entries.length, 500);
    assert.strictEqual(state.skillsLive.entries[0].id, `e${LIVE_FEED_LIMIT + 9}`);
    assert.ok(!state.skillsLive.entries.some((e) => e.id === "e9"));
  });

  test("filtering by empty session shows only active sessions; a specific session shows all its entries", () => {
    const entries = [entry("a", 2, { sessionId: "live" }), entry("b", 1, { sessionId: "idle" })];
    const sessions = [session("live", true), session("idle", false)];
    assert.deepStrictEqual(
      filterLiveEntries(entries, sessions, "").map((e) => e.id),
      ["a"]
    );
    assert.deepStrictEqual(
      filterLiveEntries(entries, sessions, "idle").map((e) => e.id),
      ["b"]
    );
  });

  test("session label falls back to tool, folder and start time", () => {
    const startedAt = new Date(2026, 11, 11, 9, 5).getTime();
    assert.strictEqual(sessionLabel(session("x", true, { title: "My chat", folder: "repo" })), "My chat");
    assert.strictEqual(sessionLabel(session("x", true, { folder: "repo", startedAt })), "CLI · repo · 09:05");
    assert.strictEqual(sessionLabel(session("x", true, { source: "vscode", startedAt })), "VS Code · no folder · 09:05");
  });
});
