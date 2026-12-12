import type { UIMessage } from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import type { AgentSettings } from "@/types/agent-permissions";
import {
  countAgentStepsSinceLastUserMessage,
  parsePriorAgentSteps,
} from "./agent-step-budget";
import { buildAgentChatInstanceId } from "./agent-chat-routing";

/** Prior agent steps for the outgoing HTTP request (includes the new user message when applicable). */
export function priorAgentStepsForOutgoingRequest(
  outgoingMessages: UIMessage[],
): number {
  return countAgentStepsSinceLastUserMessage(outgoingMessages);
}

export function countAgentStepsFromRequestMessages(messages: unknown): number {
  if (!Array.isArray(messages)) {
    return 0;
  }
  return countAgentStepsSinceLastUserMessage(messages as UIMessage[]);
}

/** Server enforcement: clients cannot under-report steps already present in `messages`. */
export function resolveEffectivePriorAgentSteps(
  messages: unknown,
  clientPriorRaw: unknown,
): number {
  const derived = countAgentStepsFromRequestMessages(messages);
  const clientPrior = parsePriorAgentSteps(clientPriorRaw);
  return Math.max(derived, clientPrior);
}

export function buildChatTransportRequestBody(options: {
  outgoingMessages: UIMessage[];
  threadId: string;
  vaultMode: VaultPersistenceMode;
  userId: string;
  vaultCacheKey: string;
  localVaultContext?: string;
  agentSettings?: AgentSettings;
  localEmbeddingsEnabled?: boolean;
  baseBody?: Record<string, unknown>;
}): Record<string, unknown> {
  const priorAgentSteps = priorAgentStepsForOutgoingRequest(
    options.outgoingMessages,
  );
  return {
    ...options.baseBody,
    messages: options.outgoingMessages,
    threadId: options.threadId,
    vaultMode: options.vaultMode,
    userId: options.userId,
    vaultCacheKey: options.vaultCacheKey,
    chatInstanceId: buildAgentChatInstanceId(
      options.vaultCacheKey,
      options.threadId,
    ),
    priorAgentSteps,
    ...(options.localVaultContext !== undefined
      ? { localVaultContext: options.localVaultContext }
      : {}),
    ...(options.agentSettings
      ? { agentSettings: options.agentSettings }
      : {}),
    ...(options.localEmbeddingsEnabled !== undefined
      ? { localEmbeddingsEnabled: options.localEmbeddingsEnabled }
      : {}),
  };
}