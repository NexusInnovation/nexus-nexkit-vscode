import { useContext, useEffect } from "preact/hooks";
import { useAppState } from "./useAppState";
import { useVSCodeAPI } from "./useVSCodeAPI";
import { AppStateDispatchContext } from "../contexts/AppStateContext";
import { AppState } from "../types/appState";
import { SkillUsageQuery } from "../../../skills-usage/models";

export function useSkillsUsage(): AppState["skillsUsage"] & {
  refresh: (query?: SkillUsageQuery) => void;
  applyFilters: (event: Event) => void;
} {
  const { skillsUsage } = useAppState();
  const dispatch = useContext(AppStateDispatchContext)!;
  const messenger = useVSCodeAPI();
  const refresh = (query: SkillUsageQuery = skillsUsage.query): void => {
    const requestId = `${Date.now()}-${Math.random()}`;
    dispatch((prev) => ({ ...prev, skillsUsage: { ...prev.skillsUsage, query, requestId, loading: true, error: undefined } }));
    messenger.sendMessage({ command: "getSkillsUsage", query, requestId });
  };
  useEffect(() => {
    if (!skillsUsage.snapshot && !skillsUsage.loading && !skillsUsage.error) {
      refresh();
    }
  }, []);
  return {
    ...skillsUsage,
    refresh,
    applyFilters: (event: Event): void => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      const field = (key: string): string => String(data.get(key) ?? "");
      refresh({
        from: field("from"),
        to: field("to"),
        project: field("project"),
        pullRequest: field("pullRequest"),
        commit: field("commit"),
        source: field("source") as SkillUsageQuery["source"],
        page: 1,
      });
    },
  };
}
