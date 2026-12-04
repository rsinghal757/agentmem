import type { LanguageModel } from "ai";

export type PrivacyClass = "local" | "remote-standard" | "remote-attested";

export type DataRetentionDisclosure = "unknown" | "documented";

/** Provider-level privacy facts for settings (no invented claims). */
export interface ProviderPrivacyMetadata {
  noteContentLeavesDevice: boolean;
  retention: DataRetentionDisclosure;
  /** Plain-language notes sourced from public docs or marked unknown. */
  retentionSummary?: string;
  transportSummary: string;
  teeDisclosure?: string;
  confidentialComputeVerified?: boolean;
}

export interface InferenceCapabilities {
  tools: boolean;
  streaming: boolean;
}

/** Per-model privacy fields merged into the catalogue. */
export interface ModelPrivacyMetadata {
  noteContentLeavesDevice: boolean;
  confidentialCompute: boolean | "unknown";
  retention: DataRetentionDisclosure;
}

/** Model metadata exposed to settings / picker UIs. */
export interface InferenceModelInfo {
  id: string;
  name?: string;
  contextLength?: number;
  tools?: boolean;
  confidentialCompute?: boolean;
  privacy?: ModelPrivacyMetadata;
}

/** Catalogue entry for one registered provider. */
export interface InferenceCatalogueProvider {
  id: string;
  displayName: string;
  privacyClass: PrivacyClass;
  available: boolean;
  privacy: ProviderPrivacyMetadata;
  capabilities: InferenceCapabilities;
  models: InferenceModelInfo[];
  defaultModelId?: string;
}

export interface InferenceCatalogue {
  defaultProviderId: string;
  providers: InferenceCatalogueProvider[];
}

/** Pluggable LLM backend (OpenRouter today; Chutes in PR 12). */
export interface InferenceProvider {
  readonly id: string;
  readonly displayName: string;
  readonly privacyClass: PrivacyClass;
  readonly capabilities: InferenceCapabilities;
  isAvailable(): boolean;
  getProviderPrivacy(): ProviderPrivacyMetadata;
  getDefaultModelId(): string;
  listModels(): Promise<InferenceModelInfo[]>;
  createLanguageModel(modelId: string): LanguageModel;
}

export interface InferenceProviderRegistry {
  getDefaultProviderId(): string;
  listProviders(): InferenceProvider[];
  listAvailableProviders(): InferenceProvider[];
  getProvider(providerId?: string): InferenceProvider;
}