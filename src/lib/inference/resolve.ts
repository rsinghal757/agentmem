import type { InferencePreferencesStorage } from "@/types/inference-preferences";
import {
  assertProviderConsent,
  InferenceConsentRequiredError,
  InferenceProviderUnavailableError,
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

export async function resolveInferenceForUser(
  userId: string,
  registry: InferenceProviderRegistry,
  preferencesStorage: InferencePreferencesStorage,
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

  try {
    assertProviderConsent(provider, stored?.providerConsents ?? {});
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