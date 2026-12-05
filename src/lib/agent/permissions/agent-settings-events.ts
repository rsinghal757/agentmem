export const AGENT_SETTINGS_CHANGED_EVENT = "agentmem:agent-settings-changed";

export function notifyAgentSettingsChanged(userId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent(AGENT_SETTINGS_CHANGED_EVENT, { detail: { userId } }),
  );
}