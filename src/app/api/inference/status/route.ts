import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getInferenceRegistry } from "@/lib/inference/registry";
import { getInferencePreferencesStorage } from "@/lib/inference/preferences/storage";
import {
  InferenceResolveError,
  resolveInferenceForUser,
} from "@/lib/inference/resolve";
import {
  agentMaxStepsResponseFields,
  withAgentMaxStepsHeaders,
} from "@/lib/agent/agent-step-response";
import {
  parseExplicitProviderConsentHeaders,
  parseHostedSelectionHintHeaders,
} from "@/lib/inference/credentials/headers";
import type {
  ByokProviderKind,
  InferenceCredentialMode,
} from "@/types/inference-credentials";

const BYOK_KINDS = new Set<ByokProviderKind>([
  "openrouter",
  "chutes",
  "openai",
  "anthropic",
  "openai-compatible",
]);

export async function GET(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const localVaultMode = url.searchParams.get("vaultMode") === "local";
  const inferenceModeParam = url.searchParams.get("inferenceMode");
  const inferenceMode: InferenceCredentialMode =
    inferenceModeParam === "byok" ? "byok" : "hosted";
  const byokConfiguredParam = url.searchParams.get("byokConfigured");
  const byokConfigured =
    byokConfiguredParam === "1" || byokConfiguredParam === "true";
  const providerIdParam = url.searchParams.get("providerId") || undefined;
  const providerKindParam = url.searchParams.get("providerKind");
  const byokProviderKind =
    providerKindParam && BYOK_KINDS.has(providerKindParam as ByokProviderKind)
      ? (providerKindParam as ByokProviderKind)
      : undefined;

  try {
    const explicitProviderConsents =
      parseExplicitProviderConsentHeaders(request.headers);
    const headerHint = parseHostedSelectionHintHeaders(request.headers);
    const hostedSelectionHint =
      inferenceMode === "hosted"
        ? headerHint ??
          (providerIdParam
            ? {
                providerId: providerIdParam,
                modelId: url.searchParams.get("modelId") || undefined,
              }
            : null)
        : null;
    const resolved = await resolveInferenceForUser(
      userId,
      getInferenceRegistry(),
      getInferencePreferencesStorage(),
      {
        localVaultMode,
        inferenceMode,
        byokConfigured: inferenceMode === "byok" ? byokConfigured : undefined,
        allowByokStatusWithoutKey: inferenceMode === "byok",
        byokProviderId: providerIdParam,
        byokProviderKind,
        explicitProviderConsents,
        hostedSelectionHint,
      },
    );
    return withAgentMaxStepsHeaders(
      NextResponse.json({
        allowed: true,
        inferenceMode: resolved.inferenceMode,
        byokConfigured: inferenceMode === "byok" ? byokConfigured : false,
        providerId: resolved.providerId,
        ...agentMaxStepsResponseFields(),
      }),
    );
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      return withAgentMaxStepsHeaders(
        NextResponse.json({
          allowed: false,
          error: error.code,
          message: error.message,
          providerId: error.providerId,
          inferenceMode: error.inferenceMode ?? inferenceMode,
          byokConfigured: inferenceMode === "byok" ? byokConfigured : false,
          settingsUrl: "/settings/inference",
          ...agentMaxStepsResponseFields(),
        }),
      );
    }
    throw error;
  }
}
