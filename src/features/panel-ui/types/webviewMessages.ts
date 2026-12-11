import { OperationMode } from "../../../shared/constants/operationMode";
import { MarketplaceNode, MarketplaceSuggestion } from "../../marketplace-management/models/marketplace";
import { DevOpsConnection } from "../../apm-devops/models/devOpsConnection";
import { WorkflowInfo } from "../../github-workflow-runner/githubWorkflowRunnerService";
import { GitHooksWebviewMessage, GitHooksExtensionMessage, GitHooksStatusData } from "./gitHooksMessages";
import { SkillUsageQuery, SkillUsageSnapshot } from "../../skills-usage/models";
import { SkillsLiveUpdate } from "../../skills-usage/skillsLiveService";

/**
 * Messages sent FROM the webview TO the extension
 */
export type WebviewMessage =
  | { command: "getSkillsUsage"; requestId: string; query: SkillUsageQuery }
  | { command: "skillsLiveStart" }
  | { command: "skillsLiveStop" }
  | { command: "webviewReady" }
  | { command: "initWorkspace" }
  | { command: "dismissInitWorkspace" }
  | { command: "getMarketplaces" }
  | { command: "addMarketplace"; source: string }
  | { command: "removeMarketplace"; source: string }
  | { command: "toggleMarketplace"; source: string; enabled: boolean }
  | { command: "togglePlugin"; path: string; enabled: boolean }
  | { command: "openMarketplaceRepo"; source: string }
  | { command: "openVsCodePluginSettings" }
  | { command: "openPluginBrowser" }
  | { command: "openFeedback" }
  | { command: "openConvertToMarkdown" }
  | { command: "createBranchFromWorkItem" }
  | { command: "openDevOpsPipelines" }
  | { command: "setMode"; mode: OperationMode }
  // APM DevOps connection messages
  | { command: "getDevOpsConnections" }
  | { command: "addDevOpsConnection"; url: string }
  | { command: "browseDevOpsProjects" }
  | { command: "removeDevOpsConnection"; connectionId: string }
  | { command: "setActiveDevOpsConnection"; connectionId: string }
  // GitHub workflow runner messages
  | { command: "listWorkflows" }
  | { command: "runWorkflow"; workflowFile: string; job?: string; event: string; dryRun: boolean; list: boolean }
  // Git hooks messages
  | GitHooksWebviewMessage;

/**
 * Messages sent FROM the extension TO the webview
 */
export type ExtensionMessage =
  | { command: "skillsUsageUpdate"; requestId: string; snapshot: SkillUsageSnapshot }
  | { command: "skillsUsageError"; requestId: string; error: string }
  | ({ command: "skillsLiveUpdate" } & SkillsLiveUpdate)
  | {
      command: "workspaceStateUpdate";
      hasWorkspace: boolean;
      isInitialized: boolean;
      isInitRefused: boolean;
      mode: OperationMode;
    }
  | {
      command: "marketplacesUpdate";
      /** Entries of `chat.plugins.marketplaces` (user scope). */
      configured: string[];
      suggested: MarketplaceSuggestion[];
      /** Configured marketplaces with their plugins. */
      tree: MarketplaceNode[];
    }
  | {
      command: "marketplaceError";
      error: string;
    }
  // APM DevOps connection messages
  | {
      command: "devOpsConnectionsUpdate";
      connections: DevOpsConnection[];
    }
  | {
      command: "devOpsConnectionError";
      error: string;
    }
  // GitHub workflow runner messages
  | {
      command: "workflowListUpdate";
      workflows: WorkflowInfo[];
    }
  // Git hooks messages
  | GitHooksExtensionMessage;
