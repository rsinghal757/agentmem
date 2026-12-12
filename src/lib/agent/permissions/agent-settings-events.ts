export const AGENT_SETTINGS_CHANGED_EVENT = "agentmem:agent-settings-changed";

export function notifyAgentSettingsChanged(userId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.dispatchEvent(
      new CustomEvent(AGENT_SETTINGS_CHANGED_EVENT, { detail: { userId } }),
    );
  } catch {
    // Incomplete window mocks (e.g. happy-dom / test stubs) may reject CustomEvent.
  }
}
