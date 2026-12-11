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

  test("reports creation and append of a jsonl file under an absolute RelativePattern base", async function () {
    this.timeout(20000);
    const file = path.join(base, "s", "events.jsonl");
    const probe = path.join(base, "probe", "events.jsonl");
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.mkdir(path.dirname(probe), { recursive: true });
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(base), "*/events.jsonl"));
    try {
      const ready = waitFor(watcher.onDidCreate, probe);
      try {
        while (true) {
          await fs.writeFile(probe, "");
          const received = await Promise.race([
            ready.promise.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 200)),
          ]);
          if (received) {
            break;
          }
          await fs.rm(probe);
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      } finally {
        ready.dispose();
      }
      const created = waitFor(watcher.onDidCreate, file);
      try {
        await fs.writeFile(file, '{"type":"session.start"}\n');
        await created.promise;
      } finally {
        created.dispose();
      }
      const changed = waitFor(watcher.onDidChange, file);
      try {
        await fs.appendFile(file, '{"type":"skill.invoked"}\n');
        await changed.promise;
      } finally {
        changed.dispose();
      }
    } finally {
      watcher.dispose();
    }
  });
});
