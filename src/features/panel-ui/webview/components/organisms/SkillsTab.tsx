import { useState } from "preact/hooks";
import { useWebviewPersistentState } from "../../hooks/useWebviewPersistentState";
import { SkillsLiveSection } from "./SkillsLiveSection";
import { SkillsUsageSection } from "./SkillsUsageSection";

type SkillsView = "live" | "history";

/** Skills tab: the live feed (default) or the unchanged local history. */
export function SkillsTab() {
  const { getWebviewState, setWebviewState } = useWebviewPersistentState();
  const [view, setView] = useState<SkillsView>(() => getWebviewState().skillsView ?? "live");
  const choose = (next: SkillsView): void => {
    setView(next);
    setWebviewState({ ...getWebviewState(), skillsView: next });
  };
  return (
    <div class="skills-tab">
      <div class="skills-view-switch" role="group" aria-label="Skills usage view">
        <button type="button" aria-pressed={view === "live"} onClick={() => choose("live")}>
          Live
        </button>
        <button type="button" aria-pressed={view === "history"} onClick={() => choose("history")}>
          History
        </button>
      </div>
      {view === "live" ? <SkillsLiveSection /> : <SkillsUsageSection />}
    </div>
  );
}
