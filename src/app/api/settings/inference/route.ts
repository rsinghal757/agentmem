import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHostedUserId } from "@/lib/auth";
import { getInferenceRegistry } from "@/lib/inference/registry";
import { getInferencePreferencesStorage } from "@/lib/inference/preferences/storage";
import {
  hasProviderConsent,
  requiresExplicitConsent,
} from "@/lib/inference/consent";
import type { InferenceProvider } from "@/types/inference";

const saveSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  consent: z.boolean().optional(),
  localVaultMode: z.boolean().optional(),
  /** When true, allow selecting providers that are only available via BYOK. */
  byokMode: z.boolean().optional(),
});

function syntheticByokProvider(providerId: string, modelId: string): InferenceProvider {
  return {
    id: providerId,
    displayName: providerId,
    privacyClass: "remote-standard",
    capabilities: { tools: true, streaming: true },
    isAvailable: () => true,
    getProviderPrivacy: () => ({
      noteContentLeavesDevice: true,
      retention: "unknown",
      transportSummary: "User-configured remote inference endpoint (BYOK).",
    }),
    getDefaultModelId: () => modelId,
    listModels: async () => [],
    createLanguageModel: (): never => {
      throw new Error("n/a");
    },
  };
}

export async function GET() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const registry = getInferenceRegistry();
  const storage = getInferencePreferencesStorage();
  const stored = await storage.getPreferences(userId);
  const defaultProvider = registry.getProvider(registry.getDefaultProviderId());

  const providerId = stored?.providerId ?? registry.getDefaultProviderId();
  let modelId =
    stored?.modelId && stored.modelId.length > 0
      ? stored.modelId
      : defaultProvider.getDefaultModelId();
  try {
    const provider = registry.getProvider(providerId);
    if (!(stored?.modelId && stored.modelId.length > 0)) {
      modelId = provider.getDefaultModelId();
    }
  } catch {
    // BYOK-only provider ids are fine — keep stored modelId.
  }

  return NextResponse.json({
    providerId,
    modelId,
    providerConsents: stored?.providerConsents ?? {},
    defaultProviderId: registry.getDefaultProviderId(),
    defaultModelId: defaultProvider.getDefaultModelId(),
  });
}

export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = saveSchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const { providerId, modelId, consent, localVaultMode, byokMode } = body.data;
  const registry = getInferenceRegistry();

  let provider: InferenceProvider;
  try {
    provider = registry.getProvider(providerId);
  } catch {
    if (!byokMode) {
      return NextResponse.json(
        {
          error: "UNKNOWN_PROVIDER",
          message: `Unknown provider "${providerId}".`,
        },
        { status: 400 },
      );
    }
    provider = syntheticByokProvider(providerId, modelId);
  }

  if (!byokMode && !provider.isAvailable()) {
    return NextResponse.json(
      {
        error: "PROVIDER_UNAVAILABLE",
        message: `Provider "${providerId}" is not configured on this server.`,
      },
      { status: 400 },
    );
  }

  const storage = getInferencePreferencesStorage();
  const existing = await storage.getPreferences(userId);
  const consents = { ...(existing?.providerConsents ?? {}) };

  const needsConsent = requiresExplicitConsent(provider, {
    defaultProviderId: registry.getDefaultProviderId(),
    providerId,
    localVaultMode: localVaultMode === true,
    inferenceMode: byokMode ? "byok" : "hosted",
  });
  if (needsConsent) {
    if (consent === true) {
      consents[providerId] = new Date().toISOString();
    } else if (!hasProviderConsent(consents, providerId)) {
      return NextResponse.json(
        {
          error: "CONSENT_REQUIRED",
          message:
            "You must confirm that note and chat context may be sent to this provider.",
        },
        { status: 400 },
      );
    }
  }

  const saved = await storage.savePreferences(userId, {
    providerId,
    modelId,
    providerConsents: consents,
  });

  return NextResponse.json({
    providerId: saved.providerId,
    modelId: saved.modelId,
    providerConsents: saved.providerConsents,
  });
}
