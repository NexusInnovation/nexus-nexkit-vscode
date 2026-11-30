import { useMemo } from "preact/hooks";
import { useAppState } from "../hooks/useAppState";
import { useMode } from "../hooks/useMode";
import { useActiveTab } from "../hooks/useActiveTab";
import { useTabOrder } from "../hooks/useTabOrder";
import { ApmActionsSection } from "./organisms/ApmActionsSection";
import { FooterSection } from "./organisms/FooterSection";
import { MarketplaceSection } from "./organisms/MarketplaceSection";
import { ApmConnectionSection } from "./organisms/ApmConnectionSection";
import { ModeSelectionSection } from "./organisms/ModeSelectionSection";
import { ToolsSection } from "./organisms/ToolsSection";
import { TabBar, TabDefinition } from "./molecules/TabBar";
import { InitializationBanner } from "./molecules/InitializationBanner";
import { SkillsUsageSection } from "./organisms/SkillsUsageSection";

const TAB_DEFINITIONS: Record<string, TabDefinition> = {
  marketplaces: { id: "marketplaces", icon: "extensions", label: "Marketplaces" },
  project: { id: "project", icon: "azure-devops", label: "Project" },
  tools: { id: "tools", icon: "tools", label: "Tools" },
  skills: { id: "skills", icon: "book", label: "Skills usage" },
};

/**
 * Root component for the Nexkit webview panel
 */
export function App() {
  const { workspace } = useAppState();
  const { isNoneMode, isDevelopersMode, isAPMMode } = useMode();

  // Project is the default (first) tab in both Developers and APM modes; the user can reorder them
  const defaultTabIds = useMemo<string[]>(() => {
    if (!workspace.isReady) {
      return [];
    }
    if (workspace.hasWorkspace && (isDevelopersMode || isAPMMode)) {
      return ["project", "marketplaces", "tools", "skills"];
    }
    return ["skills"];
  }, [isDevelopersMode, isAPMMode, workspace.hasWorkspace, workspace.isReady]);

  const [tabOrder, setTabOrder] = useTabOrder(defaultTabIds);
  const tabs = useMemo<TabDefinition[]>(() => tabOrder.map((id) => TAB_DEFINITIONS[id]), [tabOrder]);

  const tabIds = useMemo(() => tabs.map((t) => t.id), [tabs]);
  const [activeTab, setActiveTab] = useActiveTab(tabIds);

  // Compute tab badges
  const badges = useMemo<Record<string, boolean>>(() => {
    const result: Record<string, boolean> = {};

    // Show badge dot on Developer tabs until workspace is initialized or dismissed
    const showInitBadge = isDevelopersMode && !workspace.isInitialized && !workspace.isInitRefused;
    if (showInitBadge) {
      result.marketplaces = true;
      result.tools = true;
    }

    return result;
  }, [isDevelopersMode, workspace.isInitialized, workspace.isInitRefused]);
  if (!workspace.isReady) {
    return null;
  }

  return (
    <div class="container">
      {workspace.hasWorkspace && isNoneMode && <ModeSelectionSection />}
      {!workspace.hasWorkspace && <p>Open a workspace for project features. Skills usage is available globally.</p>}
      {workspace.hasWorkspace && isAPMMode && <ApmActionsSection isInitialized={workspace.isInitialized} />}

      <TabBar tabs={tabs} activeTab={activeTab} onTabChange={setActiveTab} badges={badges} onReorder={setTabOrder} />

      <div class="tab-content">
        {workspace.hasWorkspace && isDevelopersMode && <InitializationBanner />}
        {activeTab === "skills" && (
          <div class="tab-panel" role="tabpanel" id="panel-skills" aria-labelledby="tab-skills">
            <SkillsUsageSection />
          </div>
        )}
        {activeTab === "marketplaces" && (
          <div class="tab-panel" role="tabpanel" id="marketplaces-tabpanel">
            <MarketplaceSection />
          </div>
        )}
        {activeTab === "tools" && (
          <div class="tab-panel" role="tabpanel" id="tools-tabpanel">
            <ToolsSection />
          </div>
        )}
        {activeTab === "project" && (
          <div class="tab-panel" role="tabpanel" id="project-tabpanel">
            <ApmConnectionSection />
          </div>
        )}
      </div>
      <FooterSection />
    </div>
  );
}
