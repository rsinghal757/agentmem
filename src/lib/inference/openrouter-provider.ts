import { openrouter } from "@openrouter/ai-sdk-provider";
import type {
  InferenceModelInfo,
  InferenceProvider,
} from "@/types/inference";
import { OPENROUTER_PRIVACY, modelPrivacyFromProvider } from "./privacy-metadata";

const DEFAULT_MODEL_ID = "minimax/minimax-m2.5";

function openRouterApiKeyPresent(): boolean {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return Boolean(key);
}

/** OpenRouter-backed inference (current production default). */
export class OpenRouterInferenceProvider implements InferenceProvider {
  readonly id = "openrouter";
  readonly displayName = "OpenRouter";
  readonly privacyClass = "remote-standard" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  isAvailable(): boolean {
    return openRouterApiKeyPresent();
  }

  getProviderPrivacy() {
    return OPENROUTER_PRIVACY;
  }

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
        confidentialCompute: false,
        privacy: modelPrivacyFromProvider(OPENROUTER_PRIVACY, false),
      },
    ];
  }

  createLanguageModel(modelId: string) {
    if (!openRouterApiKeyPresent()) {
      throw new Error(
        "OpenRouter inference is unavailable — set OPENROUTER_API_KEY",
      );
    }
    return openrouter(modelId);
  }
}
