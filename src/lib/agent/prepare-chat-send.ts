import type { UIMessage } from "ai";
import type { AgentSettings } from "@/types/agent-permissions";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { assertOutboundInferenceAllowed } from "@/lib/inference/client-outbound-gate";
import type { InferenceGatePayload } from "@/lib/inference/chat-consent";
import { resolveCoreContextForAgent } from "@/lib/agent/context-disclosure";
import { resolveSettingsForAgentRequest } from "@/lib/agent/permissions/agent-settings-live";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";
import { buildChatTransportRequestBody } from "@/lib/agent/agent-chat-request";

export type PrepareChatSendInput = {
  outgoingMessages: UIMessage[];
  threadId: string;
  vaultMode: VaultPersistenceMode;
  userId: string;
  vaultCacheKey: string;
  /** Active consent gate from status/403 — blocks BEFORE private reads. */
  inferenceGate: InferenceGatePayload | null | undefined;
  agentSettings: AgentSettings | null | undefined;
  baseBody?: Record<string, unknown>;
  /** Injected vault read — never called when consent is absent. */
  readCoreMarkdown: (userId: string) => Promise<string>;
  /** Invoked only after consent passes. */
  readLocalEmbeddingsEnabled: () => boolean | Promise<boolean>;
};

export type PrepareChatSendResult = {
  body: Record<string, unknown>;
};

/**
 * Build the `/api/chat` transport body only after consent is confirmed.
 * Refuses to read `_core.md` or attach note context when gated.
 */
export async function prepareChatSendOrThrow(
  input: PrepareChatSendInput,
): Promise<PrepareChatSendResult> {
  assertOutboundInferenceAllowed(input.inferenceGate);

  const settingsForRequest = resolveSettingsForAgentRequest(
    input.userId || null,
    input.vaultMode,
    input.agentSettings ?? DEFAULT_AGENT_SETTINGS,
  );

  let localVaultContext: string | undefined;
  if (input.vaultMode === "local" && input.userId) {
    const coreRaw = (await input.readCoreMarkdown(input.userId)) || "";
    localVaultContext = resolveCoreContextForAgent(
      settingsForRequest.contextDisclosure,
      coreRaw,
      settingsForRequest.policy,
    ).text;
  }

  const localEmbeddingsEnabled = await input.readLocalEmbeddingsEnabled();

  return {
    body: buildChatTransportRequestBody({
      outgoingMessages: input.outgoingMessages,
      threadId: input.threadId,
      vaultMode: input.vaultMode,
      userId: input.userId,
      vaultCacheKey: input.vaultCacheKey,
      localVaultContext,
      agentSettings: settingsForRequest,
      localEmbeddingsEnabled,
      baseBody: input.baseBody,
    }),
  };
}
