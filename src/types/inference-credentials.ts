/** Bring-your-own-key (BYOK) inference credential types. */

export type InferenceCredentialMode = "hosted" | "byok";

export type ByokProviderKind =
  | "openrouter"
  | "chutes"
  | "openai"
  | "anthropic"
  | "openai-compatible";

/** Non-secret BYOK configuration (API key lives only in encrypted storage / request headers). */
export type ByokCredentialConfig = {
  providerKind: ByokProviderKind;
  /** Registry id for openrouter/chutes; synthetic id for openai/anthropic/compatible. */
  providerId: string;
  modelId: string;
  /** Required for openai-compatible; optional override for others. */
  baseUrl?: string;
};

export type ByokCredentials = ByokCredentialConfig & {
  apiKey: string;
};

export type ByokCredentialStatus = {
  configured: boolean;
  providerKind: ByokProviderKind;
  providerId: string;
  modelId: string;
  baseUrl?: string;
  /** Last 4 characters of the API key for UI display — never the full key. */
  keyHint: string;
  wrapMode: "vault" | "device";
  updatedAt: string;
};

export type ByokPassThroughPayload = ByokCredentials;
