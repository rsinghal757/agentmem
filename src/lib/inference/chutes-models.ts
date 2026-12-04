import type { InferenceModelInfo } from "@/types/inference";
import { CHUTES_PRIVACY, modelPrivacyFromProvider } from "./privacy-metadata";

export const CHUTES_API_BASE = "https://llm.chutes.ai/v1";
export const CHUTES_MODELS_URL = `${CHUTES_API_BASE}/models`;
export const CHUTES_DEFAULT_MODEL_ID = "Qwen/Qwen3.8-27B-TEE";

export type ChutesModelApiRecord = {
  id: string;
  context_length?: number;
  supported_features?: string[];
  confidential_compute?: boolean;
};

export type ChutesModelsApiResponse = {
  data?: ChutesModelApiRecord[];
};

export function mapChutesApiModels(records: ChutesModelApiRecord[]): InferenceModelInfo[] {
  return records.map((record) => {
    const tools = record.supported_features?.includes("tools") ?? false;
    const confidentialCompute = record.confidential_compute === true;
    return {
      id: record.id,
      name: record.id,
      contextLength: record.context_length,
      tools,
      confidentialCompute,
      privacy: modelPrivacyFromProvider(CHUTES_PRIVACY, confidentialCompute),
    };
  });
}

export function parseChutesModelsResponse(body: ChutesModelsApiResponse): InferenceModelInfo[] {
  const rows = body.data ?? [];
  return mapChutesApiModels(rows);
}