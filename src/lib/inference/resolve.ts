import type { InferencePreferencesStorage } from "@/types/inference-preferences";
import {
  assertInferenceConsent,
  InferenceConsentRequiredError,
  InferenceProviderUnavailableError,
  type InferenceConsentContext,
} from "./consent";
import type { InferenceProviderRegistry } from "@/types/inference";

export type ResolvedInference = {
  providerId: string;
  modelId: string;
};

export type InferenceResolveErrorCode =
  | "CONSENT_REQUIRED"
  | "PROVIDER_UNAVAILABLE"
  | "UNKNOWN_PROVIDER";

export class InferenceResolveError extends Error {
  readonly code: InferenceResolveErrorCode;
  readonly providerId?: string;

  constructor(
    code: InferenceResolveErrorCode,
    message: string,
    providerId?: string,
  ) {
    super(message);
    this.name = "InferenceResolveError";
    this.code = code;
    this.providerId = providerId;
  }
}

export type ResolveInferenceOptions = {
  localVaultMode?: boolean;
};

export async function resolveInferenceForUser(
  userId: string,
  registry: InferenceProviderRegistry,
  preferencesStorage: InferencePreferencesStorage,
  options?: ResolveInferenceOptions,
): Promise<ResolvedInference> {
  const stored = await preferencesStorage.getPreferences(userId);
  const providerId = stored?.providerId ?? registry.getDefaultProviderId();
  const provider = registry.getProvider(providerId);

  if (!provider.isAvailable()) {
    throw new InferenceResolveError(
      "PROVIDER_UNAVAILABLE",
      new InferenceProviderUnavailableError(provider.id).message,
      provider.id,
    );
  }

  const consentContext: InferenceConsentContext = {
    defaultProviderId: registry.getDefaultProviderId(),
    providerId: provider.id,
    localVaultMode: options?.localVaultMode === true,
  };

  try {
    assertInferenceConsent(
      provider,
      stored?.providerConsents ?? {},
      consentContext,
    );
  } catch (error) {
    if (error instanceof InferenceConsentRequiredError) {
      throw new InferenceResolveError(
        "CONSENT_REQUIRED",
        error.message,
        error.providerId,
      );
    }
    throw error;
  }

  const modelId =
    stored?.modelId && stored.modelId.length > 0
      ? stored.modelId
      : provider.getDefaultModelId();

  return { providerId: provider.id, modelId };
}