import * as assert from "assert";
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

/** The live skills monitor relies on VS Code watchers reporting writes to session logs outside the workspace. */
suite("Integration: file watcher outside the workspace", () => {
  let base: string;
  setup(async () => {
    base = await fs.mkdtemp(path.join(os.tmpdir(), "nexkit-watch-"));
  });
  teardown(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  const waitFor = (
    event: vscode.Event<vscode.Uri>,
    file: string,
    timeoutMs = 5000
  ): { promise: Promise<void>; dispose: () => void } => {
    let subscription: vscode.Disposable | undefined;
    let timer: NodeJS.Timeout | undefined;
    const promise = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("watcher event not received")), timeoutMs);
      subscription = event((uri) => {
        if (path.normalize(uri.fsPath).toLowerCase() === path.normalize(file).toLowerCase()) {
          resolve();
        }
      });
    });
    return {
      promise,
      dispose: () => {
        clearTimeout(timer);
        subscription?.dispose();
      },
    };
  };

  /**
   * A watcher attaches asynchronously and exposes no ready signal; on a loaded Linux runner it
   * took up to 2 s, and writes made before that produce no event. Touch a sentinel file until
   * the watcher reports it, so the assertions below only measure an attached watcher.
   */
  const waitUntilAttached = async (watcher: vscode.FileSystemWatcher, timeoutMs = 15000): Promise<void> => {
    const sentinel = path.join(base, "ready", "events.jsonl");
    await fs.mkdir(path.dirname(sentinel), { recursive: true });
    let attached = false;
    const isSentinel = (uri: vscode.Uri) => {
      attached ||= path.normalize(uri.fsPath).toLowerCase() === path.normalize(sentinel).toLowerCase();
    };
    const subscriptions = [watcher.onDidCreate(isSentinel), watcher.onDidChange(isSentinel)];
    try {
      const deadline = Date.now() + timeoutMs;
      while (!attached) {
        if (Date.now() > deadline) {
          throw new Error("watcher never attached");
        }
        await fs.appendFile(sentinel, "{}\n");
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    } finally {
      subscriptions.forEach((subscription) => subscription.dispose());
    }
  };

  test("reports creation and append of a jsonl file under an absolute RelativePattern base", async function () {
    this.timeout(30000);
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(base), "*/events.jsonl"));
    const file = path.join(base, "s", "events.jsonl");
    try {
      await waitUntilAttached(watcher);
      const created = waitFor(watcher.onDidCreate, file);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, '{"type":"session.start"}\n');
      try {
        await created.promise;
      } finally {
        created.dispose();
      }
      const changed = waitFor(watcher.onDidChange, file);
      await fs.appendFile(file, '{"type":"skill.invoked"}\n');
      try {
        await changed.promise;
      } finally {
        changed.dispose();
      }
    } finally {
      watcher.dispose();
    }
  });
});
