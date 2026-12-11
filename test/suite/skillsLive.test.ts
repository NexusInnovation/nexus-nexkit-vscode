import * as assert from "assert";
import * as sinon from "sinon";
import { PassScheduler } from "../../src/features/skills-usage/passScheduler";
import { ACTIVE_WINDOW_MS, LiveFeed } from "../../src/features/skills-usage/liveFeed";
import { SkillUsage } from "../../src/features/skills-usage/models";
import { ParsedUsage } from "../../src/features/skills-usage/parsers";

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
    assert.deepStrictEqual(starts, [0, 2500]);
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
