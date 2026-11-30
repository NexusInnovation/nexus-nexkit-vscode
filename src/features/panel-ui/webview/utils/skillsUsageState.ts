import type { AppState } from "../types/appState";
import type { ExtensionMessage } from "../../types/webviewMessages";

type UsageMessage = Extract<ExtensionMessage, { command: "skillsUsageUpdate" | "skillsUsageError" }>;

export function applySkillsUsageMessage(state: AppState, message: UsageMessage): AppState {
  if (message.requestId !== state.skillsUsage.requestId) {
    return state;
  }
  return {
    ...state,
    skillsUsage: {
      ...state.skillsUsage,
      loading: false,
      snapshot: message.command === "skillsUsageUpdate" ? message.snapshot : state.skillsUsage.snapshot,
      error: message.command === "skillsUsageError" ? message.error : undefined,
    },
  };
}
