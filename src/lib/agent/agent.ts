import { ToolLoopAgent, stepCountIs } from "ai";
import { createVaultTools } from "../vault/tools";
import { getPolicyVaultStorage } from "../vault/storage";
import { getInferenceRegistry } from "../inference/registry";
import { buildVaultSystemPrompt } from "./system-prompt";

const MAX_STEPS = parseInt(process.env.MAX_VAULT_STEPS || "15", 10);
export interface CreateAgentOptions {
  providerId?: string;
  modelId?: string;
}

/** Create a vault-aware agent scoped to one authenticated user. */
export function createAgent(userId: string, options?: CreateAgentOptions) {
  const provider = getInferenceRegistry().getProvider(options?.providerId);
  const modelId =
    options?.modelId && options.modelId.length > 0
      ? options.modelId
      : provider.getDefaultModelId();
  const model = provider.createLanguageModel(modelId);

  const policyStorage = getPolicyVaultStorage(userId);
  return new ToolLoopAgent({
    id: "vault-agent",
    model,
    tools: createVaultTools(userId, policyStorage),
    stopWhen: stepCountIs(MAX_STEPS),
    prepareCall: async (callOptions) => ({
      ...callOptions,
      model,
      instructions: await buildVaultSystemPrompt(userId, policyStorage),
    }),
  });
}