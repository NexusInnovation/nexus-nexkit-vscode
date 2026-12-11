import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";
import { ServiceContainer } from "../../src/core/serviceContainer";
import { NexkitPanelMessageHandler } from "../../src/features/panel-ui/nexkitPanelMessageHandler";
import { Commands } from "../../src/shared/constants/commands";

function createServices(): ServiceContainer {
  return {
    marketplace: {
      onDidChange: () => ({ dispose: () => undefined }),
      getConfigured: () => [],
      getSuggestions: () => [],
      getTree: async () => [],
      setPluginEnabled: async () => undefined,
      setMarketplaceEnabled: async () => undefined,
      add: async () => [],
      remove: async () => [],
      countEnabledPlugins: async () => 0,
    },
    workspaceInitialization: {
      onWorkspaceInitialized: () => ({ dispose: () => undefined }),
    },
    devOpsConfig: {
      onConnectionsChanged: () => ({ dispose: () => undefined }),
    },
    telemetry: {
      trackEvent: () => undefined,
      trackError: () => undefined,
    },
    skillsLive: {
      onDidUpdate: () => ({ dispose: () => undefined }),
      start: async () => undefined,
      stop: () => undefined,
    },
  } as unknown as ServiceContainer;
}

suite("Unit: NexkitPanelMessageHandler", () => {
  let sandbox: sinon.SinonSandbox;

  setup(() => {
    sandbox = sinon.createSandbox();
  });

  teardown(() => {
    sandbox.restore();
  });

  test("imports skills on demand and returns the request identity without telemetry", async () => {
    const services = createServices();
    const snapshot = { entries: [], statistics: [], total: 0, page: 1, pageSize: 25, scannedFiles: 0, issues: [] };
    const query = sandbox.stub().resolves(snapshot);
    services.skillsUsage = { query } as unknown as ServiceContainer["skillsUsage"];
    const telemetry = sandbox.spy(services.telemetry, "trackEvent");
    const posted: unknown[] = [];
    const view = {
      webview: {
        postMessage: (message: unknown) => {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
    };
    const handler = new NexkitPanelMessageHandler(() => view as unknown as vscode.WebviewView, services);
    assert.ok(query.notCalled);
    await handler.handleMessage({ command: "getSkillsUsage", requestId: "request", query: { page: 2, source: "cli" } });
    assert.ok(query.calledOnceWithExactly({ page: 2, source: "cli" }));
    assert.deepStrictEqual(posted, [{ command: "skillsUsageUpdate", requestId: "request", snapshot }]);
    assert.ok(telemetry.notCalled);
  });

  test("skills import errors are sanitized in both UI and logging", async () => {
    const services = createServices();
    services.skillsUsage = {
      query: sandbox.stub().rejects(new Error("PRIVATE PATH CONTENT")),
    } as unknown as ServiceContainer["skillsUsage"];
    const log = sandbox.stub();
    services.logging = { error: log } as unknown as ServiceContainer["logging"];
    const telemetry = sandbox.spy(services.telemetry, "trackError");
    const posted: unknown[] = [];
    const view = {
      webview: {
        postMessage: (message: unknown) => {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
    };
    const handler = new NexkitPanelMessageHandler(() => view as unknown as vscode.WebviewView, services);
    await handler.handleMessage({ command: "getSkillsUsage", requestId: "failed", query: {} });
    assert.deepStrictEqual(posted, [
      {
        command: "skillsUsageError",
        requestId: "failed",
        error: "Unable to read local skills usage. Check source access and retry.",
      },
    ]);
    assert.ok(log.calledOnce);
    assert.ok(!JSON.stringify(log.args).includes("PRIVATE"));
    assert.ok(telemetry.notCalled);
  });

  test("live start/stop messages drive the live service and updates are forwarded", async () => {
    const services = createServices();
    let forward: ((update: unknown) => void) | undefined;
    const start = sandbox.stub().resolves();
    const stop = sandbox.stub();
    services.skillsLive = {
      onDidUpdate: (listener: (update: unknown) => void) => {
        forward = listener;
        return { dispose: () => undefined };
      },
      start,
      stop,
    } as unknown as ServiceContainer["skillsLive"];
    const posted: unknown[] = [];
    const view = {
      webview: {
        postMessage: (message: unknown) => {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
    };
    const handler = new NexkitPanelMessageHandler(() => view as unknown as vscode.WebviewView, services);
    await handler.handleMessage({ command: "skillsLiveStart" });
    assert.ok(start.calledOnce);
    const update = { reset: true, added: [], updated: [], sessions: [], issues: [] };
    forward?.(update);
    assert.deepStrictEqual(posted, [{ command: "skillsLiveUpdate", ...update }]);
    await handler.handleMessage({ command: "skillsLiveStop" });
    assert.ok(stop.calledOnce);
  });

  test("opens the Convert to Markdown panel from the webview", async () => {
    const executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();
    const handler = new NexkitPanelMessageHandler(() => undefined, createServices());

    await handler.handleMessage({ command: "openConvertToMarkdown" });

    assert.ok(executeCommand.calledOnceWithExactly(Commands.OPEN_CONVERT_TO_MARKDOWN));
  });

  test("opens the Cron Schedule Builder from the webview", async () => {
    const executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();
    const handler = new NexkitPanelMessageHandler(() => undefined, createServices());

    await handler.handleMessage({ command: "openCronScheduleBuilder" });

    assert.ok(executeCommand.calledOnceWithExactly(Commands.OPEN_CRON_SCHEDULE_BUILDER));
  });

  test("triggers Create Branch from Work Item from the webview", async () => {
    const executeCommand = sandbox.stub(vscode.commands, "executeCommand").resolves();
    const handler = new NexkitPanelMessageHandler(() => undefined, createServices());

    await handler.handleMessage({ command: "createBranchFromWorkItem" });

    assert.ok(executeCommand.calledOnceWithExactly(Commands.CREATE_BRANCH_FROM_WORK_ITEM, { triggerSource: "panel" }));
  });

  suite("marketplaces", () => {
    function createWebview(posted: Array<{ command: string; [key: string]: unknown }>): () => vscode.WebviewView {
      const view = {
        webview: {
          postMessage: (message: { command: string }) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
      } as unknown as vscode.WebviewView;
      return () => view;
    }

    test("addMarketplace stores the source and refreshes the webview", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      const add = sandbox.stub(services.marketplace, "add").resolves(["owner/repo"]);
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "addMarketplace", source: "owner/repo" });

      assert.ok(add.calledOnceWithExactly("owner/repo"));
      assert.ok(posted.some((m) => m.command === "marketplacesUpdate"));
    });

    test("addMarketplace reports validation errors to the webview", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      sandbox.stub(services.marketplace, "add").rejects(new Error("invalid source"));
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "addMarketplace", source: "nope" });

      assert.deepStrictEqual(
        posted.find((m) => m.command === "marketplaceError"),
        { command: "marketplaceError", error: "invalid source" }
      );
    });

    test("removeMarketplace removes the source and refreshes the webview", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      const remove = sandbox.stub(services.marketplace, "remove").resolves([]);
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "removeMarketplace", source: "owner/repo" });

      assert.ok(remove.calledOnceWithExactly("owner/repo"));
      assert.ok(posted.some((m) => m.command === "marketplacesUpdate"));
    });

    test("marketplacesUpdate includes the plugin tree", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      const tree = [{ source: "owner/repo", name: "repo", isNexus: false, isAvailable: true, plugins: [] }];
      sandbox.stub(services.marketplace, "getTree").resolves(tree);
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "getMarketplaces" });

      assert.deepStrictEqual(posted.find((m) => m.command === "marketplacesUpdate")?.tree, tree);
    });

    test("togglePlugin updates the plugin and refreshes the webview", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      const setPlugin = sandbox.stub(services.marketplace, "setPluginEnabled").resolves();
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "togglePlugin", path: "C:/m/plugins/a", enabled: false });

      assert.ok(setPlugin.calledOnceWithExactly("C:/m/plugins/a", false));
      assert.ok(posted.some((m) => m.command === "marketplacesUpdate"));
    });

    test("toggleMarketplace cascades and reports errors", async () => {
      const posted: Array<{ command: string; [key: string]: unknown }> = [];
      const services = createServices();
      const setMarketplace = sandbox.stub(services.marketplace, "setMarketplaceEnabled").rejects(new Error("boom"));
      const handler = new NexkitPanelMessageHandler(createWebview(posted), services);

      await handler.handleMessage({ command: "toggleMarketplace", source: "owner/repo", enabled: true });

      assert.ok(setMarketplace.calledOnceWithExactly("owner/repo", true));
      assert.deepStrictEqual(
        posted.find((m) => m.command === "marketplaceError"),
        { command: "marketplaceError", error: "boom" }
      );
    });

    test("openMarketplaceRepo opens the GitHub repository", async () => {
      const openExternal = sandbox.stub(vscode.env, "openExternal").resolves(true);
      const handler = new NexkitPanelMessageHandler(() => undefined, createServices());

      await handler.handleMessage({ command: "openMarketplaceRepo", source: "owner/repo#main" });

      assert.strictEqual(openExternal.firstCall.args[0].toString(), "https://github.com/owner/repo");
    });
  });
});
