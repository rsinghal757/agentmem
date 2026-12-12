import type { InferenceProvider, PrivacyClass } from "@/types/inference";
import type { InferenceCredentialMode } from "@/types/inference-credentials";

export type InferenceConsentContext = {
  defaultProviderId: string;
  providerId: string;
  localVaultMode: boolean;
  /** BYOK always requires explicit consent for remote providers. */
  inferenceMode?: InferenceCredentialMode;
};

/** Remote providers always *can* receive note content; consent rules depend on context. */
export function isRemoteInferenceProvider(privacyClass: PrivacyClass): boolean {
  return privacyClass !== "local";
}

export function hasProviderConsent(
  consents: Record<string, string>,
  providerId: string,
): boolean {
  const value = consents[providerId];
  return typeof value === "string" && value.length > 0;
}

/**
 * Explicit consent is required when the user switches away from the default hosted
 * provider, when local-vault mode means note context newly leaves the device, or
 * when using bring-your-own-key mode (distinct from platform-hosted inference).
 * Default hosted OpenRouter (no settings row) is grandfathered under existing terms.
 */
export function requiresExplicitConsent(
  provider: InferenceProvider,
  context: InferenceConsentContext,
): boolean {
  if (!isRemoteInferenceProvider(provider.privacyClass)) {
    return false;
  }
  if (context.inferenceMode === "byok") {
    return true;
  }
  if (context.localVaultMode) {
    return true;
  }
  if (context.providerId !== context.defaultProviderId) {
    return true;
  }
  return false;
}

export function assertInferenceConsent(
  provider: InferenceProvider,
  consents: Record<string, string>,
  context: InferenceConsentContext,
): void {
  if (!requiresExplicitConsent(provider, context)) {
    return;
  }
  if (!hasProviderConsent(consents, provider.id)) {
    throw new InferenceConsentRequiredError(provider.id);
  }
}

export class InferenceConsentRequiredError extends Error {
  readonly code = "CONSENT_REQUIRED" as const;
  readonly providerId: string;

  constructor(providerId: string) {
    super(
      `Explicit consent is required before ${providerId} can receive note and chat context.`,
    );
    this.name = "InferenceConsentRequiredError";
    this.providerId = providerId;
  }
}

export class InferenceProviderUnavailableError extends Error {
  readonly code = "PROVIDER_UNAVAILABLE" as const;
  readonly providerId: string;

  constructor(providerId: string) {
    super(`Inference provider "${providerId}" is not configured on this deployment.`);
    this.name = "InferenceProviderUnavailableError";
    this.providerId = providerId;
  }
}