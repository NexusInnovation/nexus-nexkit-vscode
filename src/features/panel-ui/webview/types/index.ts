/**
 * Type definitions for the Nexkit webview panel
 * Re-exported from the main types file for convenience
 */

export type { WebviewMessage, ExtensionMessage } from "../../types/webviewMessages";
export type { GitHooksWebviewMessage, GitHooksExtensionMessage, GitHooksStatusData } from "../../types/gitHooksMessages";

export interface WorkspaceState {
  hasWorkspace: boolean;
  isInitialized: boolean;
}

export interface WebviewPersistentState {
  expandedState: Record<string, boolean>;
  activeTab?: string;
  /** User-defined order of the panel tabs */
  tabOrder?: string[];
  /** Skills tab view: live feed (default) or history */
  skillsView?: "live" | "history";
  /** Session filter of the live skills feed ("" = all active sessions) */
  skillsLiveSession?: string;
}
