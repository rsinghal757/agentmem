import type { InferenceProvider, PrivacyClass } from "@/types/inference";

export function providerRequiresConsent(privacyClass: PrivacyClass): boolean {
  return privacyClass !== "local";
}

export function hasProviderConsent(
  consents: Record<string, string>,
  providerId: string,
): boolean {
  const value = consents[providerId];
  return typeof value === "string" && value.length > 0;
}

export function assertProviderConsent(
  provider: InferenceProvider,
  consents: Record<string, string>,
): void {
  if (!providerRequiresConsent(provider.privacyClass)) {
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