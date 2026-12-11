import * as vscode from "vscode";
import { SettingsManager } from "../../core/settingsManager";
import { Commands } from "../../shared/constants/commands";
import { WebviewMessage, ExtensionMessage } from "./types/webviewMessages";
import { ServiceContainer } from "../../core/serviceContainer";
import { MarketplaceNode } from "../marketplace-management/models/marketplace";
import { MarketplacePluginReader } from "../marketplace-management/marketplacePluginReader";

/**
 * Handles message processing and business logic for the Nexkit panel webview
 *
 * This class acts as a bridge between:
 * - The webview UI (Preact components)
 * - The extension backend services (MarketplaceService, TelemetryService, etc.)
 *
 * Message Flow:
 * 1. Webview sends message → handleMessage() routes to appropriate handler
 * 2. Handler processes request using backend services
 * 3. Handler sends response back to webview via sendMessage()
 */
export class NexkitPanelMessageHandler {
  private readonly _messageHandlers: Map<string, (message: WebviewMessage) => Promise<void>>;

  constructor(
    private readonly getWebview: () => vscode.WebviewView | undefined,
    private readonly _services: ServiceContainer
  ) {
    this._messageHandlers = new Map([
      ["webviewReady", this.handleWebviewReady.bind(this)],
      ["getSkillsUsage", this.handleGetSkillsUsage.bind(this)],
      ["skillsLiveStart", this.handleSkillsLiveStart.bind(this)],
      ["skillsLiveStop", this.handleSkillsLiveStop.bind(this)],
      ["initWorkspace", this.handleInitWorkspace.bind(this)],
      ["dismissInitWorkspace", this.handleDismissInitWorkspace.bind(this)],
      ["getMarketplaces", this.handleGetMarketplaces.bind(this)],
      ["addMarketplace", this.handleAddMarketplace.bind(this)],
      ["removeMarketplace", this.handleRemoveMarketplace.bind(this)],
      ["toggleMarketplace", this.handleToggleMarketplace.bind(this)],
      ["togglePlugin", this.handleTogglePlugin.bind(this)],
      ["openMarketplaceRepo", this.handleOpenMarketplaceRepo.bind(this)],
      ["openVsCodePluginSettings", this.handleOpenVsCodePluginSettings.bind(this)],
      ["openPluginBrowser", this.handleOpenPluginBrowser.bind(this)],
      ["openFeedback", this.handleOpenFeedback.bind(this)],
      ["openConvertToMarkdown", this.handleOpenConvertToMarkdown.bind(this)],
      ["createBranchFromWorkItem", this.handleCreateBranchFromWorkItem.bind(this)],
      ["openDevOpsPipelines", this.handleOpenDevOpsPipelines.bind(this)],
      ["setMode", this.handleSetMode.bind(this)],
      // APM DevOps connection handlers
      ["getDevOpsConnections", this.handleGetDevOpsConnections.bind(this)],
      ["addDevOpsConnection", this.handleAddDevOpsConnection.bind(this)],
      ["browseDevOpsProjects", this.handleBrowseDevOpsProjects.bind(this)],
      ["removeDevOpsConnection", this.handleRemoveDevOpsConnection.bind(this)],
      ["setActiveDevOpsConnection", this.handleSetActiveDevOpsConnection.bind(this)],
      // GitHub workflow runner handlers
      ["listWorkflows", this.handleListWorkflows.bind(this)],
      ["runWorkflow", this.handleRunWorkflow.bind(this)],
      // Git hooks handlers
      ["getGitHooksStatus", this.handleGetGitHooksStatus.bind(this)],
      ["setupGitHooks", this.handleSetupGitHooks.bind(this)],
      ["syncGitHooksFromGithub", this.handleSyncGitHooksFromGithub.bind(this)],
      ["enableGitHooks", this.handleEnableGitHooks.bind(this)],
      ["disableGitHooks", this.handleDisableGitHooks.bind(this)],
    ]);

    // Forward live skill loads to the webview (at most one message per second)
    this._services.skillsLive.onDidUpdate((update) => this.sendToWebview({ command: "skillsLiveUpdate", ...update }));

    // Auto-refresh marketplaces when the setting changes (including manual settings.json edits)
    this._services.marketplace.onDidChange(() => void this.sendMarketplaces());

    // Auto-refresh all data when workspace is initialized
    this._services.workspaceInitialization.onWorkspaceInitialized(() => this.initialize());

    // Auto-refresh DevOps connections when they change
    this._services.devOpsConfig.onConnectionsChanged(() => this.sendDevOpsConnections());
  }

  public async handleMessage(message: WebviewMessage): Promise<void> {
    const handler = this._messageHandlers.get(message.command);
    if (handler) {
      await handler(message);
    } else {
      console.warn(`[Nexkit] Unknown webview command: ${message.command}`);
    }
  }

  public async initialize(): Promise<void> {
    this.sendWorkspaceState();
    await this.sendMarketplaces();
    this.sendDevOpsConnections();
    this.sendWorkflowList();
  }

  // ============================================================================
  // MESSAGE HANDLERS - Process webview requests
  // ============================================================================

  private async handleWebviewReady(message: WebviewMessage): Promise<void> {
    await this.initialize();
  }

  private async handleGetSkillsUsage(message: WebviewMessage & { command: "getSkillsUsage" }): Promise<void> {
    try {
      const snapshot = await this._services.skillsUsage.query(message.query ?? {});
      this.sendToWebview({ command: "skillsUsageUpdate", requestId: message.requestId, snapshot });
    } catch {
      this._services.logging.error("Skills usage import failed. Source paths and content are not logged.");
      this.sendToWebview({
        command: "skillsUsageError",
        requestId: message.requestId,
        error: "Unable to read local skills usage. Check source access and retry.",
      });
    }
  }

  private async handleSkillsLiveStart(): Promise<void> {
    try {
      await this._services.skillsLive.start();
    } catch {
      this._services.logging.error("Live skills monitor failed to start. Source paths and content are not logged.");
    }
  }

  private async handleSkillsLiveStop(): Promise<void> {
    this._services.skillsLive.stop();
  }

  /** Releases live watchers when the panel is hidden or disposed (the webview is not retained when hidden). */
  public stopLiveSkills(): void {
    this._services.skillsLive.stop();
  }

  private async handleInitWorkspace(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("initWorkspace");
    await vscode.commands.executeCommand(Commands.INIT_WORKSPACE);
    this.sendWorkspaceState();
  }

  private async handleDismissInitWorkspace(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("dismissInitWorkspace");
    await SettingsManager.setWorkspaceInitPromptDismissed(true);
    this.sendWorkspaceState();
  }

  // ============================================================================
  // MARKETPLACE HANDLERS
  // ============================================================================

  private async handleGetMarketplaces(message: WebviewMessage): Promise<void> {
    await this.sendMarketplaces();
  }

  private async handleAddMarketplace(message: WebviewMessage & { command: "addMarketplace" }): Promise<void> {
    this.trackWebviewAction("addMarketplace");
    try {
      await this._services.marketplace.add(message.source);
      await this.sendMarketplaces();
    } catch (error) {
      this.sendToWebview({
        command: "marketplaceError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleRemoveMarketplace(message: WebviewMessage & { command: "removeMarketplace" }): Promise<void> {
    this.trackWebviewAction("removeMarketplace");
    try {
      const enabledCount = await this._services.marketplace.countEnabledPlugins(message.source);
      if (enabledCount > 0) {
        const choice = await vscode.window.showWarningMessage(
          `Removing this marketplace will disable its ${enabledCount} enabled plugin(s).`,
          { modal: true },
          "Remove"
        );
        if (choice !== "Remove") {
          return;
        }
      }
      await this._services.marketplace.remove(message.source);
      await this.sendMarketplaces();
    } catch (error) {
      console.error("Failed to remove marketplace:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.removeMarketplace",
      });
      this.sendToWebview({
        command: "marketplaceError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleToggleMarketplace(message: WebviewMessage & { command: "toggleMarketplace" }): Promise<void> {
    this.trackWebviewAction("toggleMarketplace");
    await this.runMarketplaceAction("toggleMarketplace", () =>
      this._services.marketplace.setMarketplaceEnabled(message.source, message.enabled)
    );
  }

  private async handleTogglePlugin(message: WebviewMessage & { command: "togglePlugin" }): Promise<void> {
    this.trackWebviewAction("togglePlugin");
    await this.runMarketplaceAction("togglePlugin", () =>
      this._services.marketplace.setPluginEnabled(message.path, message.enabled)
    );
  }

  private async handleOpenMarketplaceRepo(message: WebviewMessage & { command: "openMarketplaceRepo" }): Promise<void> {
    this.trackWebviewAction("openMarketplaceRepo");
    const url = MarketplacePluginReader.toUrl(message.source);
    if (!url) {
      return;
    }
    if (url.toLowerCase().startsWith("file:")) {
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.parse(url));
    } else {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }
  }

  private async handleOpenVsCodePluginSettings(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("openVsCodePluginSettings");
    try {
      await vscode.commands.executeCommand("aiCustomization.openManagementEditor", "plugins");
    } catch {
      // Older VS Code builds: fall back to the plugin browser.
      await vscode.commands.executeCommand("workbench.agentPlugins.browse");
    }
  }

  private async runMarketplaceAction(context: string, action: () => Promise<void>): Promise<void> {
    try {
      await action();
      await this.sendMarketplaces();
    } catch (error) {
      console.error(`Failed to ${context}:`, error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: `webview.${context}`,
      });
      this.sendToWebview({ command: "marketplaceError", error: error instanceof Error ? error.message : String(error) });
    }
  }

  private async handleOpenPluginBrowser(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("openPluginBrowser");
    await vscode.commands.executeCommand("workbench.agentPlugins.browse");
  }
  private async handleOpenFeedback(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("openFeedback");
    await vscode.commands.executeCommand(Commands.OPEN_FEEDBACK);
  }

  private async handleOpenConvertToMarkdown(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("openConvertToMarkdown");
    await vscode.commands.executeCommand(Commands.OPEN_CONVERT_TO_MARKDOWN);
  }

  private async handleCreateBranchFromWorkItem(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("createBranchFromWorkItem");
    await vscode.commands.executeCommand(Commands.CREATE_BRANCH_FROM_WORK_ITEM, { triggerSource: "panel" });
  }

  private async handleOpenDevOpsPipelines(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("openDevOpsPipelines");
    await vscode.commands.executeCommand(Commands.OPEN_DEVOPS_PIPELINES);
  }

  private async handleSetMode(message: WebviewMessage & { command: "setMode" }): Promise<void> {
    this.trackWebviewAction("setMode");
    try {
      await SettingsManager.setMode(message.mode);
      await SettingsManager.setWorkspaceInitialized(true);
      this.sendWorkspaceState();
      this._services.telemetry.trackEvent("mode.selected", {
        mode: message.mode,
        context: "webview",
      });
    } catch (error) {
      console.error("Failed to set mode:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.setMode",
      });
    }
  }

  // ============================================================================
  // APM DEVOPS CONNECTION HANDLERS
  // ============================================================================

  private async handleGetDevOpsConnections(message: WebviewMessage): Promise<void> {
    this.sendDevOpsConnections();
  }

  private async handleAddDevOpsConnection(message: WebviewMessage & { command: "addDevOpsConnection" }): Promise<void> {
    this.trackWebviewAction("addDevOpsConnection");
    try {
      await this._services.devOpsConfig.addConnection(message.url);
      this.sendDevOpsConnections();
    } catch (error) {
      console.error("Failed to add DevOps connection:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.addDevOpsConnection",
      });
      this.sendToWebview({
        command: "devOpsConnectionError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleBrowseDevOpsProjects(): Promise<void> {
    this.trackWebviewAction("browseDevOpsProjects");
    try {
      const url = await this._services.devOpsProjectBrowser.browse();
      if (url) {
        await this._services.devOpsConfig.addConnection(url);
        this.sendDevOpsConnections();
      }
    } catch (error) {
      console.error("Failed to browse DevOps projects:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.browseDevOpsProjects",
      });
      this.sendToWebview({
        command: "devOpsConnectionError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleRemoveDevOpsConnection(message: WebviewMessage & { command: "removeDevOpsConnection" }): Promise<void> {
    this.trackWebviewAction("removeDevOpsConnection");
    try {
      await this._services.devOpsConfig.removeConnection(message.connectionId);
      this.sendDevOpsConnections();
    } catch (error) {
      console.error("Failed to remove DevOps connection:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.removeDevOpsConnection",
      });
      this.sendToWebview({
        command: "devOpsConnectionError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleSetActiveDevOpsConnection(
    message: WebviewMessage & { command: "setActiveDevOpsConnection" }
  ): Promise<void> {
    this.trackWebviewAction("setActiveDevOpsConnection");
    try {
      await this._services.devOpsConfig.setActiveConnection(message.connectionId);
      this.sendDevOpsConnections();
    } catch (error) {
      console.error("Failed to set active DevOps connection:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.setActiveDevOpsConnection",
      });
      this.sendToWebview({
        command: "devOpsConnectionError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ============================================================================
  // GITHUB WORKFLOW RUNNER HANDLERS
  // ============================================================================

  private async handleListWorkflows(message: WebviewMessage): Promise<void> {
    await this.sendWorkflowList();
  }

  private async handleRunWorkflow(message: WebviewMessage & { command: "runWorkflow" }): Promise<void> {
    this.trackWebviewAction("runWorkflow");
    await this._services.githubWorkflowRunner.runWorkflow({
      workflowFile: message.workflowFile,
      job: message.job,
      event: message.event,
      dryRun: message.dryRun,
      list: message.list,
    });
  }

  // ============================================================================
  // GIT HOOKS HANDLERS
  // ============================================================================

  private async handleGetGitHooksStatus(message: WebviewMessage): Promise<void> {
    try {
      const status = await this._services.gitHooks.getStatus();
      this.sendToWebview({
        command: "gitHooksStatusUpdate",
        status,
      });
    } catch (error) {
      console.error("Failed to get git hooks status:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.getGitHooksStatus",
      });
      this.sendToWebview({
        command: "gitHooksError",
        error: error instanceof Error ? error.message : "Failed to get git hooks status",
      });
    }
  }

  private async handleSetupGitHooks(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("setupGitHooks");
    try {
      await this._services.gitHooks.setup();
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "setup",
        success: true,
        message: "Git hooks setup completed successfully",
      });
    } catch (error) {
      console.error("Failed to setup git hooks:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.setupGitHooks",
      });
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "setup",
        success: false,
        message: error instanceof Error ? error.message : "Failed to setup git hooks",
      });
    }
  }

  private async handleSyncGitHooksFromGithub(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("syncGitHooksFromGithub");
    try {
      await this._services.gitHooks.syncWithGitHub();
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "sync",
        success: true,
        message: "Git hooks synced from GitHub successfully",
      });
    } catch (error) {
      console.error("Failed to sync git hooks from GitHub:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.syncGitHooksFromGithub",
      });
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "sync",
        success: false,
        message: error instanceof Error ? error.message : "Failed to sync git hooks from GitHub",
      });
    }
  }

  private async handleEnableGitHooks(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("enableGitHooks");
    try {
      await this._services.gitHooks.enable();
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "enable",
        success: true,
        message: "Git hooks enabled",
      });
    } catch (error) {
      console.error("Failed to enable git hooks:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.enableGitHooks",
      });
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "enable",
        success: false,
        message: error instanceof Error ? error.message : "Failed to enable git hooks",
      });
    }
  }

  private async handleDisableGitHooks(message: WebviewMessage): Promise<void> {
    this.trackWebviewAction("disableGitHooks");
    try {
      await this._services.gitHooks.disable();
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "disable",
        success: true,
        message: "Git hooks disabled",
      });
    } catch (error) {
      console.error("Failed to disable git hooks:", error);
      this._services.telemetry.trackError(error instanceof Error ? error : new Error(String(error)), {
        context: "webview.disableGitHooks",
      });
      this.sendToWebview({
        command: "gitHooksOperationComplete",
        operation: "disable",
        success: false,
        message: error instanceof Error ? error.message : "Failed to disable git hooks",
      });
    }
  }

  // ============================================================================
  // DATA SENDERS - Send data to webview
  // ============================================================================

  private sendWorkspaceState(): void {
    const hasWorkspace = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
    const isInitialized = SettingsManager.isWorkspaceInitialized();
    const isInitRefused = SettingsManager.isWorkspaceInitPromptDismissed();
    const mode = SettingsManager.getMode();

    this.sendToWebview({
      command: "workspaceStateUpdate",
      hasWorkspace,
      isInitialized,
      isInitRefused,
      mode,
    });
  }

  private async sendMarketplaces(): Promise<void> {
    let tree: MarketplaceNode[] = [];
    try {
      tree = await this._services.marketplace.getTree();
    } catch (error) {
      console.error("Failed to read marketplace plugins:", error);
    }
    this.sendToWebview({
      command: "marketplacesUpdate",
      configured: this._services.marketplace.getConfigured(),
      suggested: this._services.marketplace.getSuggestions(),
      tree,
    });
  }

  private async sendDevOpsConnections(): Promise<void> {
    try {
      const connections = await this._services.devOpsConfig.getConnections();
      this.sendToWebview({
        command: "devOpsConnectionsUpdate",
        connections,
      });
    } catch (error) {
      console.error("Failed to fetch DevOps connections:", error);
      this.sendToWebview({
        command: "devOpsConnectionError",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async sendWorkflowList(): Promise<void> {
    try {
      const workflows = await this._services.githubWorkflowRunner.listWorkflows();
      this.sendToWebview({
        command: "workflowListUpdate",
        workflows,
      });
    } catch (error) {
      console.error("Failed to list workflows:", error);
    }
  }

  /**
   * Sends a message to the webview
   */
  private sendToWebview(message: ExtensionMessage): void {
    const view = this.getWebview();
    if (view) {
      view.webview.postMessage(message);
    }
  }

  /**
   * Tracks telemetry for user actions in the webview
   */
  private trackWebviewAction(actionName: string): void {
    this._services.telemetry.trackEvent("ui.button.clicked", {
      buttonName: actionName,
      source: "webview",
    });
  }
}
