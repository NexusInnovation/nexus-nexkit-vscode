import { useEffect, useState } from "preact/hooks";
import { useAppState } from "./useAppState";
import { useVSCodeAPI } from "./useVSCodeAPI";
import { useWebviewPersistentState } from "./useWebviewPersistentState";
import { AppState } from "../types/appState";
import { SkillUsage } from "../../../skills-usage/models";
import { filterLiveEntries } from "../utils/skillsLiveState";

/** Starts the live monitor while mounted (watchers exist only while the view is shown) and keeps the session filter. */
export function useSkillsLive(): AppState["skillsLive"] & {
  sessionId: string;
  setSessionId: (sessionId: string) => void;
  visible: SkillUsage[];
} {
  const { skillsLive } = useAppState();
  const messenger = useVSCodeAPI();
  const { getWebviewState, setWebviewState } = useWebviewPersistentState();
  const [stored, setStored] = useState<string>(() => getWebviewState().skillsLiveSession ?? "");

  useEffect(() => {
    messenger.sendMessage({ command: "skillsLiveStart" });
    return () => messenger.sendMessage({ command: "skillsLiveStop" });
  }, [messenger]);

  // A remembered session that is no longer known falls back to all active sessions.
  const sessionId = skillsLive.sessions.some((s) => s.id === stored) ? stored : "";
  return {
    ...skillsLive,
    sessionId,
    setSessionId: (next: string): void => {
      setStored(next);
      setWebviewState({ ...getWebviewState(), skillsLiveSession: next });
    },
    visible: filterLiveEntries(skillsLive.entries, skillsLive.sessions, sessionId),
  };
}
