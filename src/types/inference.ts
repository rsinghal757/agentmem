import type { LanguageModel } from "ai";

export type PrivacyClass = "local" | "remote-standard" | "remote-attested";

export interface InferenceCapabilities {
  tools: boolean;
  streaming: boolean;
}

/** Model metadata exposed to settings / picker UIs. */
export interface InferenceModelInfo {
  id: string;
  name?: string;
  contextLength?: number;
  tools?: boolean;
  confidentialCompute?: boolean;
}

/** Pluggable LLM backend (OpenRouter today; Chutes in PR 12). */
export interface InferenceProvider {
  readonly id: string;
  readonly displayName: string;
  readonly privacyClass: PrivacyClass;
  readonly capabilities: InferenceCapabilities;
  listModels(): Promise<InferenceModelInfo[]>;
  createLanguageModel(modelId: string): LanguageModel;
}

export interface InferenceProviderRegistry {
  getDefaultProviderId(): string;
  listProviders(): InferenceProvider[];
  getProvider(providerId?: string): InferenceProvider;
}