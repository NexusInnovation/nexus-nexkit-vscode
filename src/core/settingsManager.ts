import * as vscode from "vscode";
import { OperationMode } from "../shared/constants/operationMode";

/**
 * Centralized manager for all Nexkit extension settings and workspace state
 */
export class SettingsManager {
  private static context: vscode.ExtensionContext;

  private static readonly NEXKIT_SECTION = "nexkit";
  private static readonly TELEMETRY_SECTION = "telemetry";
  private static readonly CHAT_SECTION = "chat";
  private static readonly PLUGIN_MARKETPLACES = "plugins.marketplaces";
  private static readonly PLUGIN_LOCATIONS = "pluginLocations";

  // Workspace state keys
  private static readonly WORKSPACE_INITIALIZED_KEY = "workspaceInitialized";
  private static readonly WORKSPACE_INIT_PROMPT_DISMISSED_KEY = "workspaceInitPromptDismissed";

  // Workspace settings
  private static readonly WORKSPACE_MCP_SERVERS = "workspace.mcpServers";

  // MCP Setup settings
  private static readonly MCP_SETUP_DISMISSED = "mcpSetup.dismissed";

  // Ruleset validation state keys (WorkspaceState)
  private static readonly RULESET_VALIDATION_APPROVED_STATE_KEY = "nexkit.rulesetValidation.approved";
  private static readonly RULESET_VALIDATION_NOTICE_SHOWN_STATE_KEY = "nexkit.rulesetValidation.noticeShown";

  // Telemetry settings
  private static readonly TELEMETRY_ENABLED = "telemetry.enabled";
  private static readonly TELEMETRY_CONNECTION_STRING = "telemetry.connectionString";
  private static readonly TELEMETRY_LEVEL = "telemetryLevel";

  // Extension update settings
  private static readonly EXTENSION_AUTO_CHECK_UPDATES = "extension.autoCheckUpdates";
  private static readonly EXTENSION_UPDATE_CHECK_INTERVAL = "extension.updateCheckInterval";

  // Convert to Markdown settings
  private static readonly CONVERT_TO_MARKDOWN_PYTHON_PATH = "convertToMarkdown.pythonPath";

  // Extension update state keys (GlobalState)
  private static readonly EXTENSION_LAST_UPDATE_CHECK_STATE_KEY = "nexkit.extension.lastUpdateCheck";

  // Mode settings
  private static readonly MODE = "mode";

  // User mode settings
  private static readonly USER_MODE = "userMode";

  // First time user state key (GlobalState)
  private static readonly FIRST_TIME_USER_KEY = "nexkit.firstTimeUser";

  // APM DevOps state keys (WorkspaceState)
  private static readonly ACTIVE_DEVOPS_CONNECTION_KEY = "activeDevOpsConnection";
  private static readonly DEVOPS_CONNECTIONS_KEY = "devOpsConnections";

  /**
   * Workspace-state keys for "Refuse Forever" confirmation dialogs.
   */
  public static readonly CONFIRMATION_KEYS = {
    CHAT_SETTINGS: "nexkit.confirm.chatSettings.refused",
    mcpUserServer: (serverName: string) => `nexkit.confirm.mcpUser.${serverName}.refused`,
    mcpWorkspaceServer: (serverName: string) => `nexkit.confirm.mcpWorkspace.${serverName}.refused`,
  } as const;

  /**
   * Initialize the SettingsManager with the extension context
   * Must be called during extension activation
   */
  static initialize(context: vscode.ExtensionContext): void {
    this.context = context;
  }

  // Workspace Initialization (using workspace state)
  static isWorkspaceInitialized(): boolean {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.workspaceState.get<boolean>(this.WORKSPACE_INITIALIZED_KEY, false);
  }

  static async setWorkspaceInitialized(value: boolean): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.workspaceState.update(this.WORKSPACE_INITIALIZED_KEY, value);
  }

  // Workspace Initialization Prompt (using workspace state)
  static isWorkspaceInitPromptDismissed(): boolean {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.workspaceState.get<boolean>(this.WORKSPACE_INIT_PROMPT_DISMISSED_KEY, false);
  }

  static async setWorkspaceInitPromptDismissed(value: boolean): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.workspaceState.update(this.WORKSPACE_INIT_PROMPT_DISMISSED_KEY, value);
  }

  // MCP Setup
  static isMcpSetupDismissed(): boolean {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<boolean>(this.MCP_SETUP_DISMISSED, false);
  }

  static async setMcpSetupDismissed(value: boolean): Promise<void> {
    await vscode.workspace
      .getConfiguration(this.NEXKIT_SECTION)
      .update(this.MCP_SETUP_DISMISSED, value, vscode.ConfigurationTarget.Global);
  }

  static isRulesetValidationApproved(repoFingerprint: string): boolean {
    if (!this.context) {
      return false;
    }
    const approvals = this.context.workspaceState.get<Record<string, boolean>>(this.RULESET_VALIDATION_APPROVED_STATE_KEY, {});
    return approvals[repoFingerprint] ?? false;
  }

  static async setRulesetValidationApproved(repoFingerprint: string, value: boolean): Promise<void> {
    if (!this.context) {
      return;
    }
    const approvals = this.context.workspaceState.get<Record<string, boolean>>(this.RULESET_VALIDATION_APPROVED_STATE_KEY, {});
    approvals[repoFingerprint] = value;
    await this.context.workspaceState.update(this.RULESET_VALIDATION_APPROVED_STATE_KEY, approvals);
  }

  static async setRulesetValidationNoticeShown(repoFingerprint: string, value: boolean): Promise<void> {
    if (!this.context) {
      return;
    }
    const notices = this.context.workspaceState.get<Record<string, boolean>>(this.RULESET_VALIDATION_NOTICE_SHOWN_STATE_KEY, {});
    notices[repoFingerprint] = value;
    await this.context.workspaceState.update(this.RULESET_VALIDATION_NOTICE_SHOWN_STATE_KEY, notices);
  }

  // Telemetry
  static isNexkitTelemetryEnabled(): boolean {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<boolean>(this.TELEMETRY_ENABLED, true);
  }

  static getVSCodeTelemetryLevel(): string {
    return vscode.workspace.getConfiguration(this.TELEMETRY_SECTION).get<string>(this.TELEMETRY_LEVEL, "all");
  }

  static getTelemetryConnectionString(): string | undefined {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<string>(this.TELEMETRY_CONNECTION_STRING);
  }

  // Convert to Markdown
  static getConvertToMarkdownPythonPath(): string {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<string>(this.CONVERT_TO_MARKDOWN_PYTHON_PATH, "");
  }

  static getSkillsUsageRoots(key: "copilotHomes" | "userDataRoots"): string[] {
    const value = vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<unknown>(`skillsUsage.${key}`, []);
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()) : [];
  }

  // Extension Updates
  static isAutoCheckUpdatesEnabled(): boolean {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<boolean>(this.EXTENSION_AUTO_CHECK_UPDATES, true);
  }

  static getUpdateCheckIntervalHours(): number {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<number>(this.EXTENSION_UPDATE_CHECK_INTERVAL, 24);
  }

  static getLastUpdateCheck(): number {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.globalState.get<number>(this.EXTENSION_LAST_UPDATE_CHECK_STATE_KEY, 0);
  }

  static async setLastUpdateCheck(timestamp: number): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.globalState.update(this.EXTENSION_LAST_UPDATE_CHECK_STATE_KEY, timestamp);
  }

  // User Mode
  static getUserMode(): string {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<string>(this.USER_MODE, "notset");
  }

  static async setUserMode(mode: "APM" | "Developer" | "notset"): Promise<void> {
    await vscode.workspace.getConfiguration(this.NEXKIT_SECTION).update(this.USER_MODE, mode, vscode.ConfigurationTarget.Global);
  }

  // First Time User (using global state)
  static isFirstTimeUser(): boolean {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.globalState.get<boolean>(this.FIRST_TIME_USER_KEY, true);
  }

  static async setFirstTimeUser(value: boolean): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.globalState.update(this.FIRST_TIME_USER_KEY, value);
  }

  // Mode
  static getMode(): OperationMode {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<OperationMode>(this.MODE, OperationMode.None);
  }

  static async setMode(mode: OperationMode): Promise<void> {
    await vscode.workspace.getConfiguration(this.NEXKIT_SECTION).update(this.MODE, mode, vscode.ConfigurationTarget.Global);
  }

  // Agent plugin marketplaces (VS Code `chat.plugins.marketplaces`, user scope)
  static getPluginMarketplaces(): string[] {
    const value = vscode.workspace.getConfiguration(this.CHAT_SECTION).inspect<string[]>(this.PLUGIN_MARKETPLACES)?.globalValue;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  }

  static async setPluginMarketplaces(marketplaces: string[]): Promise<void> {
    await vscode.workspace
      .getConfiguration(this.CHAT_SECTION)
      .update(this.PLUGIN_MARKETPLACES, marketplaces, vscode.ConfigurationTarget.Global);
  }

  // Agent plugin locations (VS Code `chat.pluginLocations`, user scope): plugin folder → enabled
  static getPluginLocations(): Record<string, boolean> {
    const value = vscode.workspace
      .getConfiguration(this.CHAT_SECTION)
      .inspect<Record<string, boolean>>(this.PLUGIN_LOCATIONS)?.globalValue;
    return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  }

  static async setPluginLocations(locations: Record<string, boolean>): Promise<void> {
    await vscode.workspace
      .getConfiguration(this.CHAT_SECTION)
      .update(this.PLUGIN_LOCATIONS, locations, vscode.ConfigurationTarget.Global);
  }

  // Commit Message
  static isCommitMessageEnabled(): boolean {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<boolean>("commitMessage.enabled", true);
  }

  static getCommitMessageModel(): string {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<string>("commitMessage.model", "");
  }

  static getCommitMessageSystemPrompt(): string {
    return vscode.workspace.getConfiguration(this.NEXKIT_SECTION).get<string>("commitMessage.systemPrompt", "");
  }

  // Active DevOps Connection (using workspace state)
  static getActiveDevOpsConnection(): string | null {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.workspaceState.get<string | null>(this.ACTIVE_DEVOPS_CONNECTION_KEY, null);
  }

  static async setActiveDevOpsConnection(connectionId: string | null): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.workspaceState.update(this.ACTIVE_DEVOPS_CONNECTION_KEY, connectionId);
  }

  // DevOps Connections List (using workspace state)
  static getDevOpsConnectionsList<T>(): T[] {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    return this.context.workspaceState.get<T[]>(this.DEVOPS_CONNECTIONS_KEY, []);
  }

  static async setDevOpsConnectionsList<T>(connections: T[]): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.workspaceState.update(this.DEVOPS_CONNECTIONS_KEY, connections);
  }

  // Confirmation "Refused Forever" state (WorkspaceState)

  static isConfirmationRefusedForever(key: string): boolean {
    if (!this.context) {
      return false;
    }
    return this.context.workspaceState.get<boolean>(key, false);
  }

  static async setConfirmationRefusedForever(key: string, value: boolean): Promise<void> {
    if (!this.context) {
      throw new Error("SettingsManager not initialized. Call SettingsManager.initialize() first.");
    }
    await this.context.workspaceState.update(key, value);
  }

  static isConfirmChatSettingsRefused(): boolean {
    return this.isConfirmationRefusedForever(this.CONFIRMATION_KEYS.CHAT_SETTINGS);
  }

  static async setConfirmChatSettingsRefused(value: boolean): Promise<void> {
    await this.setConfirmationRefusedForever(this.CONFIRMATION_KEYS.CHAT_SETTINGS, value);
  }

  static isConfirmMcpUserServerRefused(serverName: string): boolean {
    return this.isConfirmationRefusedForever(this.CONFIRMATION_KEYS.mcpUserServer(serverName));
  }

  static async setConfirmMcpUserServerRefused(serverName: string, value: boolean): Promise<void> {
    await this.setConfirmationRefusedForever(this.CONFIRMATION_KEYS.mcpUserServer(serverName), value);
  }

  static isConfirmMcpWorkspaceServerRefused(serverName: string): boolean {
    return this.isConfirmationRefusedForever(this.CONFIRMATION_KEYS.mcpWorkspaceServer(serverName));
  }

  static async setConfirmMcpWorkspaceServerRefused(serverName: string, value: boolean): Promise<void> {
    await this.setConfirmationRefusedForever(this.CONFIRMATION_KEYS.mcpWorkspaceServer(serverName), value);
  }
}
