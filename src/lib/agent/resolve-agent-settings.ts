import type { AgentSettings, AgentSettingsStorage } from "@/types/agent-permissions";
import {
  mergeAuthoritativeAgentPolicy,
  mergeAuthoritativeContextDisclosure,
} from "./permissions/merge";
import { getAuthoritativeAgentSettings } from "./permissions/database-storage";

export async function resolveAgentSettingsForChat(
  userId: string,
  storage: AgentSettingsStorage,
  clientProposal: unknown,
): Promise<AgentSettings> {
  const authoritative = await getAuthoritativeAgentSettings(userId, storage);

  if (!clientProposal || typeof clientProposal !== "object") {
    return authoritative;
  }

  const proposal = clientProposal as {
    policy?: unknown;
    contextDisclosure?: unknown;
  };

  return {
    policy: mergeAuthoritativeAgentPolicy(authoritative.policy, proposal.policy),
    contextDisclosure: mergeAuthoritativeContextDisclosure(
      authoritative.contextDisclosure,
      proposal.contextDisclosure,
    ),
  };
}