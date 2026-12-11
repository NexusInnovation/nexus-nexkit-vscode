/**
 * Runs a pass at most once per interval and never two at a time.
 * The first request after a calm interval runs immediately; requests received meanwhile share one later pass.
 */
export class PassScheduler {
  private _timer?: NodeJS.Timeout;
  private _running = false;
  private _pending = false;
  private _disposed = false;
  private _lastFinish?: number;

  constructor(
    private readonly _run: () => Promise<void>,
    private readonly _intervalMs = 1000
  ) {}

  public request(): void {
    if (this._disposed) {
      return;
    }
    this._pending = true;
    this.schedule();
  }

  public dispose(): void {
    this._disposed = true;
    this._pending = false;
    clearTimeout(this._timer);
    this._timer = undefined;
  }

  private schedule(): void {
    if (!this._pending || this._running || this._timer || this._disposed) {
      return;
    }
    const wait = this._lastFinish === undefined ? 0 : this._lastFinish + this._intervalMs - Date.now();
    if (wait <= 0) {
      void this.runPass();
      return;
    }
    this._timer = setTimeout(() => {
      this._timer = undefined;
      this.schedule();
    }, wait);
  }

  private async runPass(): Promise<void> {
    this._pending = false;
    this._running = true;
    try {
      await this._run();
    } catch {
      // A failed pass must not stop later passes; the pass reports its own errors.
    } finally {
      this._lastFinish = Date.now();
      this._running = false;
      this.schedule();
    }
  }
}
