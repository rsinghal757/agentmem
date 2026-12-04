import { createOpenAI } from "@ai-sdk/openai";
import type {
  InferenceModelInfo,
  InferenceProvider,
} from "@/types/inference";
import {
  CHUTES_API_BASE,
  CHUTES_DEFAULT_MODEL_ID,
  CHUTES_MODELS_URL,
  parseChutesModelsResponse,
  type ChutesModelsApiResponse,
} from "./chutes-models";
import { CHUTES_PRIVACY, modelPrivacyFromProvider } from "./privacy-metadata";

export type ChutesModelFetcher = (url: string) => Promise<ChutesModelsApiResponse>;

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedModels: InferenceModelInfo[] | null = null;
let cacheExpiresAt = 0;

async function defaultFetchModels(url: string): Promise<ChutesModelsApiResponse> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Chutes model catalogue request failed: ${response.status}`);
  }
  return (await response.json()) as ChutesModelsApiResponse;
}

function getChutesApiKey(): string | undefined {
  const key = process.env.CHUTES_API_KEY?.trim();
  return key || undefined;
}

/** Chutes OpenAI-compatible inference (Bittensor subnet via https://llm.chutes.ai/v1). */
export class ChutesInferenceProvider implements InferenceProvider {
  readonly id = "chutes";
  readonly displayName = "Chutes";
  readonly privacyClass = "remote-attested" as const;
  readonly capabilities = { tools: true, streaming: true } as const;

  constructor(
    private readonly fetchModels: ChutesModelFetcher = defaultFetchModels,
    private readonly cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  ) {}

  isAvailable(): boolean {
    return Boolean(getChutesApiKey());
  }

  getProviderPrivacy() {
    return CHUTES_PRIVACY;
  }

  getDefaultModelId(): string {
    return process.env.CHUTES_MODEL || CHUTES_DEFAULT_MODEL_ID;
  }

  async listModels(): Promise<InferenceModelInfo[]> {
    if (!this.isAvailable()) {
      return [];
    }

    const now = Date.now();
    if (cachedModels && now < cacheExpiresAt) {
      return cachedModels;
    }

    try {
      const body = await this.fetchModels(CHUTES_MODELS_URL);
      cachedModels = parseChutesModelsResponse(body);
      cacheExpiresAt = now + this.cacheTtlMs;
      return cachedModels;
    } catch {
      if (cachedModels) {
        return cachedModels;
      }
      return [
        {
          id: this.getDefaultModelId(),
          name: this.getDefaultModelId(),
          tools: true,
          confidentialCompute: true,
          privacy: modelPrivacyFromProvider(CHUTES_PRIVACY, true),
        },
      ];
    }
  }

  createLanguageModel(modelId: string) {
    const apiKey = getChutesApiKey();
    if (!apiKey) {
      throw new Error("Chutes inference is unavailable — set CHUTES_API_KEY");
    }

    const client = createOpenAI({
      baseURL: CHUTES_API_BASE,
      apiKey,
      name: "chutes",
    });
    return client.chat(modelId);
  }
}

/** Reset module-level model cache (tests). */
export function resetChutesModelCache(): void {
  cachedModels = null;
  cacheExpiresAt = 0;
}