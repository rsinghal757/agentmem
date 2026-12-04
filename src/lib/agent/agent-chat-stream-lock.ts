/** Blocks vault mode switches while an agent HTTP stream is in flight. */
let agentChatStreamActive = false;

export function setAgentChatStreamActive(active: boolean): void {
  agentChatStreamActive = active;
}

export function isAgentChatStreamActive(): boolean {
  return agentChatStreamActive;
}

/** Reset for unit tests. */
export function resetAgentChatStreamLockForTests(): void {
  agentChatStreamActive = false;
}