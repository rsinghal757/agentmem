import type { InferenceModelInfo } from "@/types/inference";
import { CHUTES_PRIVACY, modelPrivacyFromProvider } from "./privacy-metadata";

/** Minimal catalogue row when live Chutes fetch fails (no invented TEE flags). */
export function chutesCatalogueFallbackModel(modelId: string): InferenceModelInfo {
  return {
    id: modelId,
    name: modelId,
    tools: true,
    privacy: modelPrivacyFromProvider(CHUTES_PRIVACY, undefined),
  };
}