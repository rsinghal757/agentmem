import { openrouter } from "@openrouter/ai-sdk-provider";
import type {
  InferenceModelInfo,
  InferenceProvider,
} from "@/types/inference";

const DEFAULT_MODEL_ID = "minimax/minimax-m2.5";

/** OpenRouter-backed inference (current production default). */
export class OpenRouterInferenceProvider implements InferenceProvider {
  readonly id = "openrouter";
  readonly displayName = "OpenRouter";
  readonly privacyClass = "remote-standard" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  getDefaultModelId(): string {
    return process.env.OPENAI_MODEL || DEFAULT_MODEL_ID;
  }

  async listModels(): Promise<InferenceModelInfo[]> {
    const modelId = this.getDefaultModelId();
    return [
      {
        id: modelId,
        name: modelId,
        tools: true,
      },
    ];
  }

  createLanguageModel(modelId: string) {
    return openrouter(modelId);
  }
}