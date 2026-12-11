import { OperationMode } from "../../../../shared/constants/operationMode";
import { MarketplaceNode, MarketplaceSuggestion } from "../../../marketplace-management/models/marketplace";
/**
 * Global application state types for the Nexkit webview
 * Centralized state management to prevent timing issues with component mounting
 */

import { DevOpsConnection } from "../../../apm-devops/models/devOpsConnection";
import { WorkflowInfo } from "../../../github-workflow-runner/githubWorkflowRunnerService";
import { SkillUsage, SkillUsageQuery, SkillUsageSnapshot } from "../../../skills-usage/models";
import { LiveSession } from "../../../skills-usage/liveFeed";

/**
 * Complete application state
 */
export interface AppState {
  skillsUsage: {
    query: SkillUsageQuery;
    requestId?: string;
    loading: boolean;
    snapshot?: SkillUsageSnapshot;
    error?: string;
  };
  /** Live feed of skill loads in active sessions, newest first, capped in memory. */
  skillsLive: {
    entries: SkillUsage[];
    sessions: LiveSession[];
    issues: string[];
  };
  /**
   * Workspace state
   */
  workspace: {
    hasWorkspace: boolean;
    isInitialized: boolean;
    isInitRefused: boolean; // User explicitly dismissed the initialization prompt
    isReady: boolean; // Whether initial workspace state has been received from extension
    mode: OperationMode; // Operation mode
  };

  /**
   * Plugin marketplaces state (chat.plugins.marketplaces)
   */
  marketplaces: {
    configured: string[];
    suggested: MarketplaceSuggestion[];
    tree: MarketplaceNode[];
    isReady: boolean;
    error?: string;
  };

  /**
   * APM DevOps connection state
   */
  devOpsConnections: {
    list: DevOpsConnection[];
    isReady: boolean;
    error?: string;
  };

  /**
   * GitHub workflow runner state
   */
  workflows: {
    list: WorkflowInfo[];
    isReady: boolean;
  };
}

/**
 * Initial state for the application
 */
export const initialAppState: AppState = {
  skillsUsage: { query: {}, loading: false },
  skillsLive: { entries: [], sessions: [], issues: [] },
  workspace: {
    hasWorkspace: false,
    isInitialized: false,
    isInitRefused: false,
    isReady: false,
    mode: OperationMode.None,
  },
  marketplaces: {
    configured: [],
    suggested: [],
    tree: [],
    isReady: false,
  },
  devOpsConnections: {
    list: [],
    isReady: false,
  },
  workflows: {
    list: [],
    isReady: false,
  },
};
