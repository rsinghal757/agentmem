import { ToolLoopAgent, stepCountIs } from "ai";
import { createVaultTools } from "../vault/tools";
import { getPolicyVaultStorage } from "../vault/storage";
import { getInferenceRegistry } from "../inference/registry";
import { createLanguageModelFromByok } from "../inference/credentials/create-model";
import { buildVaultSystemPrompt } from "./system-prompt";
import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import type { ByokCredentials } from "@/types/inference-credentials";
import {
  DEFAULT_AGENT_CONTEXT_DISCLOSURE,
  DEFAULT_AGENT_PERMISSION_POLICY,
} from "./permissions/defaults";

import {
  getServerMaxAgentStepsPerTurn,
  remainingAgentStepsForTurn,
} from "./agent-step-budget";

export function getMaxVaultAgentSteps(): number {
  return getServerMaxAgentStepsPerTurn();
}

export interface CreateAgentOptions {
  providerId?: string;
  modelId?: string;
  /** When true, vault tools are client-executed (no server Postgres access). */
  localVaultMode?: boolean;
  /** `_core.md` body supplied by the browser when `localVaultMode` is true. */
  localVaultCoreContext?: string;
  /** Steps already consumed in this user turn (client continuations). */
  priorAgentSteps?: number;
  permissionPolicy?: AgentPermissionPolicy;
  contextDisclosure?: AgentContextDisclosure;
  /** Client vault retrieval preference for semantic search in hosted tool runs. */
  localEmbeddingsEnabled?: boolean;
  /** Request-scoped BYOK credentials (never persisted). */
  byokCredentials?: ByokCredentials | null;
}

/** Create a vault-aware agent scoped to one authenticated user. */
export function createAgent(userId: string, options?: CreateAgentOptions) {
  const byok = options?.byokCredentials ?? null;
  const model = byok
    ? createLanguageModelFromByok({
        ...byok,
        modelId:
          options?.modelId && options.modelId.length > 0
            ? options.modelId
            : byok.modelId,
      })
    : (() => {
        const provider = getInferenceRegistry().getProvider(options?.providerId);
        const modelId =
          options?.modelId && options.modelId.length > 0
            ? options.modelId
            : provider.getDefaultModelId();
        return provider.createLanguageModel(modelId);
      })();

  const localVaultMode = options?.localVaultMode === true;
  const policyStorage = getPolicyVaultStorage(userId);
  const permissionPolicy =
    options?.permissionPolicy ?? DEFAULT_AGENT_PERMISSION_POLICY;
  const contextDisclosure =
    options?.contextDisclosure ?? DEFAULT_AGENT_CONTEXT_DISCLOSURE;
  const priorSteps =
    typeof options?.priorAgentSteps === "number" &&
    Number.isFinite(options.priorAgentSteps)
      ? Math.max(0, Math.floor(options.priorAgentSteps))
      : 0;
  const stepsRemaining = remainingAgentStepsForTurn(priorSteps);
  const stopAfterSteps = stepsRemaining > 0 ? stepsRemaining : 1;

  return new ToolLoopAgent({
    id: "vault-agent",
    model,
    tools: createVaultTools(userId, {
      execution: localVaultMode ? "client" : "server",
      storage: policyStorage,
      permissionPolicy,
      contextDisclosure,
      embeddingsEnabled: options?.localEmbeddingsEnabled,
    }),
    stopWhen: stepCountIs(stopAfterSteps),
    prepareCall: async (callOptions) => ({
      ...callOptions,
      model,
      instructions: localVaultMode
        ? await buildVaultSystemPrompt(userId, undefined, {
            coreContextOverride: options?.localVaultCoreContext ?? "",
            contextDisclosure,
            permissionPolicy,
          })
        : await buildVaultSystemPrompt(userId, policyStorage, {
            contextDisclosure,
            permissionPolicy,
          }),
    }),
  });
}