import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/lib/auth";
import { getInferenceRegistry } from "@/lib/inference/registry";
import { getInferencePreferencesStorage } from "@/lib/inference/preferences/storage";
import {
  hasProviderConsent,
  requiresExplicitConsent,
} from "@/lib/inference/consent";

const saveSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  consent: z.boolean().optional(),
  localVaultMode: z.boolean().optional(),
});

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const registry = getInferenceRegistry();
  const storage = getInferencePreferencesStorage();
  const stored = await storage.getPreferences(userId);
  const defaultProvider = registry.getProvider(registry.getDefaultProviderId());

  const providerId = stored?.providerId ?? registry.getDefaultProviderId();
  const provider = registry.getProvider(providerId);
  const modelId =
    stored?.modelId && stored.modelId.length > 0
      ? stored.modelId
      : provider.getDefaultModelId();

  return NextResponse.json({
    providerId,
    modelId,
    providerConsents: stored?.providerConsents ?? {},
    defaultProviderId: registry.getDefaultProviderId(),
    defaultModelId: defaultProvider.getDefaultModelId(),
  });
}

export async function PUT(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = saveSchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const { providerId, modelId, consent, localVaultMode } = body.data;
  const registry = getInferenceRegistry();
  const provider = registry.getProvider(providerId);

  if (!provider.isAvailable()) {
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