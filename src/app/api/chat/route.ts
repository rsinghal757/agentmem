import { NextResponse } from "next/server";
import { createAgentUIStreamResponse } from "ai";
import { createAgent } from "@/lib/agent/agent";
import { requireUserId } from "@/lib/auth";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";
import { getInferenceRegistry } from "@/lib/inference/registry";
import { getInferencePreferencesStorage } from "@/lib/inference/preferences/storage";
import {
  InferenceResolveError,
  resolveInferenceForUser,
} from "@/lib/inference/resolve";
import {
  getServerMaxAgentStepsPerTurn,
  isPriorAgentStepsOverBudget,
} from "@/lib/agent/agent-step-budget";
import { resolveEffectivePriorAgentSteps } from "@/lib/agent/agent-chat-request";
import {
  agentMaxStepsResponseFields,
  agentMaxStepsResponseHeaders,
  withAgentMaxStepsHeaders,
} from "@/lib/agent/agent-step-response";
import { resolveAgentSettingsForChat } from "@/lib/agent/resolve-agent-settings";
import { getAgentSettingsStorage } from "@/lib/agent/permissions/database-storage";
import { resolveCoreContextForAgent } from "@/lib/agent/context-disclosure";
import { validateChatRequestRouting } from "@/lib/agent/agent-chat-routing";
import {
  parseByokPassThroughHeaders,
  parseExplicitProviderConsentHeaders,
  parseHostedSelectionHintHeaders,
  parseInferenceModeHeader,
  redactByokSecretsFromValue,
} from "@/lib/inference/credentials/headers";
import { validatePublicHttpsUrl } from "@/lib/inference/credentials/validate-base-url";

export async function POST(request: Request) {
  const {
    messages,
    vaultMode,
    localVaultContext,
    priorAgentSteps,
    agentSettings,
    localEmbeddingsEnabled,
    userId: claimedUserId,
    vaultCacheKey: claimedVaultCacheKey,
    threadId: claimedThreadId,
  } = await request.json();
  const userId = await requireUserId();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const routing = validateChatRequestRouting({
    authenticatedUserId: userId,
    claimedUserId,
    claimedVaultCacheKey,
    claimedThreadId,
    claimedVaultMode: vaultMode,
  });
  if (!routing.ok) {
    return withAgentMaxStepsHeaders(
      NextResponse.json(
        {
          error: routing.error,
          message: routing.message,
          ...agentMaxStepsResponseFields(),
        },
        { status: routing.status },
      ),
    );
  }

  // Guest partition keys must never drive hosted vault tools / server storage.
  if (
    routing.vaultMode === "hosted" &&
    userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)
  ) {
    return withAgentMaxStepsHeaders(
      NextResponse.json(
        {
          error: "Unauthorized",
          message:
            "Hosted vault chat requires an authenticated identity. Sign in, or use local vault mode.",
          ...agentMaxStepsResponseFields(),
        },
        { status: 401 },
      ),
    );
  }

  const localVaultMode = routing.vaultMode === "local";
  const byokCredentials = parseByokPassThroughHeaders(request.headers);
  if (byokCredentials?.baseUrl) {
    const baseUrlCheck = validatePublicHttpsUrl(byokCredentials.baseUrl);
    if (!baseUrlCheck.ok) {
      return withAgentMaxStepsHeaders(
        NextResponse.json(
          {
            error: "INVALID_BYOK_BASE_URL",
            message: baseUrlCheck.error,
            ...agentMaxStepsResponseFields(),
          },
          { status: 400 },
        ),
      );
    }
  }
  const headerMode = parseInferenceModeHeader(request.headers);
  const inferenceMode =
    headerMode === "byok" || byokCredentials != null ? "byok" : "hosted";
  const explicitProviderConsents =
    parseExplicitProviderConsentHeaders(request.headers);
  const hostedSelectionHint =
    inferenceMode === "hosted"
      ? parseHostedSelectionHintHeaders(request.headers)
      : null;

  const parsedPriorSteps = resolveEffectivePriorAgentSteps(
    messages,
    priorAgentSteps,
  );

  if (isPriorAgentStepsOverBudget(parsedPriorSteps)) {
    return withAgentMaxStepsHeaders(
      NextResponse.json(
        {
          error: "AGENT_STEP_BUDGET_EXCEEDED",
          message: `Agent step limit (${getServerMaxAgentStepsPerTurn()}) reached for this turn.`,
          maxSteps: getServerMaxAgentStepsPerTurn(),
          priorAgentSteps: parsedPriorSteps,
          ...agentMaxStepsResponseFields(),
        },
        { status: 429 },
      ),
    );
  }

  try {
    const resolved = await resolveInferenceForUser(
      userId,
      getInferenceRegistry(),
      getInferencePreferencesStorage(),
      {
        localVaultMode,
        inferenceMode,
        byokConfigured: byokCredentials != null,
        byokCredentials,
        explicitProviderConsents,
        hostedSelectionHint,
      },
    );

    const agentSettingsResolved = await resolveAgentSettingsForChat(
      userId,
      getAgentSettingsStorage(),
      agentSettings,
    );

    const localVaultCoreContext =
      localVaultMode && typeof localVaultContext === "string"
        ? resolveCoreContextForAgent(
            agentSettingsResolved.contextDisclosure,
            localVaultContext,
            agentSettingsResolved.policy,
          ).text
        : undefined;

    return createAgentUIStreamResponse({
      agent: createAgent(userId, {
        providerId: resolved.providerId,
        modelId: resolved.modelId,
        localVaultMode,
        localVaultCoreContext,
        priorAgentSteps: parsedPriorSteps,
        permissionPolicy: agentSettingsResolved.policy,
        contextDisclosure: agentSettingsResolved.contextDisclosure,
        localEmbeddingsEnabled: Boolean(localEmbeddingsEnabled),
        byokCredentials: resolved.byokCredentials ?? null,
      }),
      uiMessages: messages,
      headers: agentMaxStepsResponseHeaders(),
    });
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      const payload = redactByokSecretsFromValue({
        error: error.code,
        message: error.message,
        providerId: error.providerId,
        inferenceMode: error.inferenceMode ?? inferenceMode,
        settingsUrl: "/settings/inference",
        ...agentMaxStepsResponseFields(),
      });
      return withAgentMaxStepsHeaders(
        NextResponse.json(payload, {
          status:
            error.code === "CONSENT_REQUIRED" ||
            error.code === "BYOK_CREDENTIALS_REQUIRED"
              ? 403
              : 503,
        }),
      );
    }
    throw error;
  }
}
