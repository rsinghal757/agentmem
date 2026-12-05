import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import type { AgentSettings } from "@/types/agent-permissions";
import { readClientAgentSettings } from "./client-storage";
import { DEFAULT_AGENT_SETTINGS } from "./defaults";

/** Read the freshest agent settings for tool execution (local reads storage each call). */
export function resolveLiveAgentSettings(
  userId: string | null,
  vaultMode: VaultPersistenceMode | null,
  hostedFallback: AgentSettings = DEFAULT_AGENT_SETTINGS,
): AgentSettings {
  if (!userId) {
    return hostedFallback;
  }
  if (vaultMode === "local") {
    return readClientAgentSettings(userId);
  }
  return hostedFallback;
}

export function resolveSettingsForAgentRequest(
  userId: string | null,
  vaultMode: VaultPersistenceMode,
  hostedFallback: AgentSettings,
): AgentSettings {
  return resolveLiveAgentSettings(userId, vaultMode, hostedFallback);
}