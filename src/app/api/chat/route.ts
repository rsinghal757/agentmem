import { NextResponse } from "next/server";
import { createAgentUIStreamResponse } from "ai";
import { createAgent } from "@/lib/agent/agent";
import { requireUserId } from "@/lib/auth";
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

export async function POST(request: Request) {
  const {
    messages,
    vaultMode,
    localVaultContext,
    priorAgentSteps,
    agentSettings,
    localEmbeddingsEnabled,
  } = await request.json();
  const localVaultMode = vaultMode === "local";
  const userId = await requireUserId();

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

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
      { localVaultMode },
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
      }),
      uiMessages: messages,
      headers: agentMaxStepsResponseHeaders(),
    });
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      return withAgentMaxStepsHeaders(
        NextResponse.json(
          {
            error: error.code,
            message: error.message,
            providerId: error.providerId,
            settingsUrl: "/settings/inference",
            ...agentMaxStepsResponseFields(),
          },
          { status: error.code === "CONSENT_REQUIRED" ? 403 : 503 },
        ),
      );
    }
    throw error;
  }
}