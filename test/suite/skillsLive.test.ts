import * as assert from "assert";
import * as sinon from "sinon";
import { PassScheduler } from "../../src/features/skills-usage/passScheduler";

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
