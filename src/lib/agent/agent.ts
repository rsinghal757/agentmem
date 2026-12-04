import { ToolLoopAgent, stepCountIs } from "ai";
import { createVaultTools } from "../vault/tools";
import { getInferenceRegistry } from "../inference/registry";
import { buildVaultSystemPrompt } from "./system-prompt";

const MAX_STEPS = parseInt(process.env.MAX_VAULT_STEPS || "15", 10);
const DEFAULT_MODEL_ID = process.env.OPENAI_MODEL || "minimax/minimax-m2.5";

export interface CreateAgentOptions {
  providerId?: string;
  modelId?: string;
}

/** Create a vault-aware agent scoped to one authenticated user. */
export function createAgent(userId: string, options?: CreateAgentOptions) {
  const provider = getInferenceRegistry().getProvider(options?.providerId);
  const model = provider.createLanguageModel(options?.modelId ?? DEFAULT_MODEL_ID);

  return new ToolLoopAgent({
    id: "vault-agent",
    model,
    tools: createVaultTools(userId),
    stopWhen: stepCountIs(MAX_STEPS),
    prepareCall: async (callOptions) => ({
      ...callOptions,
      model,
      instructions: await buildVaultSystemPrompt(userId),
    }),
  });
}