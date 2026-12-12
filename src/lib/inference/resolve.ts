import type { InferencePreferencesStorage } from "@/types/inference-preferences";
import type {
  ByokCredentials,
  ByokProviderKind,
  InferenceCredentialMode,
} from "@/types/inference-credentials";
import type { InferenceProvider, InferenceProviderRegistry } from "@/types/inference";
import { isClerkConfigured } from "@/lib/clerk/is-clerk-configured";
import {
  assertInferenceConsent,
  InferenceConsentRequiredError,
  InferenceProviderUnavailableError,
  type InferenceConsentContext,
} from "./consent";
import { resolveByokProviderId } from "./credentials/create-model";

export type ResolvedInference = {
  providerId: string;
  modelId: string;
  inferenceMode: InferenceCredentialMode;
  byokCredentials?: ByokCredentials;
};

export type InferenceResolveErrorCode =
  | "CONSENT_REQUIRED"
  | "PROVIDER_UNAVAILABLE"
  | "BYOK_CREDENTIALS_REQUIRED"
  | "UNKNOWN_PROVIDER";

export class InferenceResolveError extends Error {
  readonly code: InferenceResolveErrorCode;
  readonly providerId?: string;
  readonly inferenceMode?: InferenceCredentialMode;

  constructor(
    code: InferenceResolveErrorCode,
    message: string,
    providerId?: string,
    inferenceMode?: InferenceCredentialMode,
  ) {
    super(message);
    this.name = "InferenceResolveError";
    this.code = code;
    this.providerId = providerId;
    this.inferenceMode = inferenceMode;
  }
}

export type ResolveInferenceOptions = {
  localVaultMode?: boolean;
  inferenceMode?: InferenceCredentialMode;
  /** True when the client has account-scoped BYOK material configured. */
  byokConfigured?: boolean;
  /** Request-scoped pass-through credentials (never persisted server-side). */
  byokCredentials?: ByokCredentials | null;
  /**
   * When true, BYOK may resolve for consent/status without a pass-through key.
   * Chat must leave this false so a real key is required.
   */
  allowByokStatusWithoutKey?: boolean;
  /** Preferred BYOK provider id when credentials are not yet attached. */
  byokProviderId?: string;
  byokProviderKind?: ByokProviderKind;
  byokModelId?: string;
};

function isRegistryProvider(
  registry: InferenceProviderRegistry,
  providerId: string,
): boolean {
  try {
    registry.getProvider(providerId);
    return true;
  } catch {
    return false;
  }
}

function syntheticRemoteProvider(
  providerId: string,
  modelId: string,
): InferenceProvider {
  return {
    id: providerId,
    displayName: providerId,
    privacyClass: "remote-standard",
    capabilities: { tools: true, streaming: true },
    isAvailable: () => true,
    getProviderPrivacy: () => ({
      noteContentLeavesDevice: true,
      retention: "unknown",
      transportSummary: "User-configured remote inference endpoint.",
    }),
    getDefaultModelId: () => modelId,
    listModels: async () => [],
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
}

function assertConsentOrThrow(
  provider: InferenceProvider,
  consents: Record<string, string>,
  consentContext: InferenceConsentContext,
  inferenceMode: InferenceCredentialMode,
): void {
  try {
    assertInferenceConsent(provider, consents, consentContext);
  } catch (error) {
    if (error instanceof InferenceConsentRequiredError) {
      throw new InferenceResolveError(
        "CONSENT_REQUIRED",
        error.message,
        error.providerId,
        inferenceMode,
      );
    }
    throw error;
  }
}

export async function resolveInferenceForUser(
  userId: string,
  registry: InferenceProviderRegistry,
  preferencesStorage: InferencePreferencesStorage,
  options?: ResolveInferenceOptions,
): Promise<ResolvedInference> {
  const inferenceMode: InferenceCredentialMode =
    options?.inferenceMode === "byok" ? "byok" : "hosted";
  const stored = await preferencesStorage.getPreferences(userId);
  const consents = stored?.providerConsents ?? {};

  if (inferenceMode === "byok") {
    const byok = options?.byokCredentials ?? null;
    const configured =
      options?.byokConfigured === true || byok != null;

    if (!configured) {
      throw new InferenceResolveError(
        "BYOK_CREDENTIALS_REQUIRED",
        "Add your own API key in inference settings to use bring-your-own-key mode.",
        stored?.providerId,
        "byok",
      );
    }

    if (!byok && !options?.allowByokStatusWithoutKey) {
      throw new InferenceResolveError(
        "BYOK_CREDENTIALS_REQUIRED",
        "Add your own API key in inference settings to use bring-your-own-key mode.",
        stored?.providerId,
        "byok",
      );
    }

    const providerId = byok
      ? resolveByokProviderId(byok)
      : options?.byokProviderId ||
        stored?.providerId ||
        options?.byokProviderKind ||
        "openai";
    const modelId =
      byok?.modelId?.trim() ||
      options?.byokModelId ||
      stored?.modelId ||
      (isRegistryProvider(registry, providerId)
        ? registry.getProvider(providerId).getDefaultModelId()
        : "default");

    const provider = isRegistryProvider(registry, providerId)
      ? registry.getProvider(providerId)
      : syntheticRemoteProvider(providerId, modelId);

    // Accountless production (no Clerk): guest BYOK consent is collected in the
    // client settings UI. When pass-through credentials are present for local
    // vault mode, synthesize consent so chat does not 403/500 without a hosted
    // preferences row.
    let effectiveConsents = consents;
    if (
      !isClerkConfigured() &&
      options?.localVaultMode === true &&
      byok != null &&
      !consents[provider.id]
    ) {
      effectiveConsents = {
        ...consents,
        [provider.id]: new Date().toISOString(),
      };
    }

    assertConsentOrThrow(
      provider,
      effectiveConsents,
      {
        defaultProviderId: registry.getDefaultProviderId(),
        providerId: provider.id,
        localVaultMode: options?.localVaultMode === true,
        inferenceMode: "byok",
      },
      "byok",
    );

    return {
      providerId: provider.id,
      modelId,
      inferenceMode: "byok",
      ...(byok ? { byokCredentials: byok } : {}),
    };
  }

  const providerId = stored?.providerId ?? registry.getDefaultProviderId();
  const provider = registry.getProvider(providerId);

  if (!provider.isAvailable()) {
    throw new InferenceResolveError(
      "PROVIDER_UNAVAILABLE",
      new InferenceProviderUnavailableError(provider.id).message,
      provider.id,
      "hosted",
    );
  }

  assertConsentOrThrow(
    provider,
    consents,
    {
      defaultProviderId: registry.getDefaultProviderId(),
      providerId: provider.id,
      localVaultMode: options?.localVaultMode === true,
      inferenceMode: "hosted",
    },
    "hosted",
  );

  const modelId =
    stored?.modelId && stored.modelId.length > 0
      ? stored.modelId
      : provider.getDefaultModelId();

  return { providerId: provider.id, modelId, inferenceMode: "hosted" };
}
