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
  getMaxAgentStepsPerTurn,
  isPriorAgentStepsOverBudget,
} from "@/lib/agent/agent-step-budget";
import { resolveEffectivePriorAgentSteps } from "@/lib/agent/agent-chat-request";

export async function POST(request: Request) {
  const { messages, vaultMode, localVaultContext, priorAgentSteps } =
    await request.json();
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
    return NextResponse.json(
      {
        error: "AGENT_STEP_BUDGET_EXCEEDED",
        message: `Agent step limit (${getMaxAgentStepsPerTurn()}) reached for this turn.`,
        maxSteps: getMaxAgentStepsPerTurn(),
        priorAgentSteps: parsedPriorSteps,
      },
      { status: 429 },
    );
  }

  try {
    const resolved = await resolveInferenceForUser(
      userId,
      getInferenceRegistry(),
      getInferencePreferencesStorage(),
      { localVaultMode },
    );

    const localVaultCoreContext =
      localVaultMode && typeof localVaultContext === "string"
        ? localVaultContext
        : undefined;

    return createAgentUIStreamResponse({
      agent: createAgent(userId, {
        providerId: resolved.providerId,
        modelId: resolved.modelId,
        localVaultMode,
        localVaultCoreContext,
        priorAgentSteps: parsedPriorSteps,
      }),
      uiMessages: messages,
    });
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      return NextResponse.json(
        {
          error: error.code,
          message: error.message,
          providerId: error.providerId,
          settingsUrl: "/settings/inference",
        },
        { status: error.code === "CONSENT_REQUIRED" ? 403 : 503 },
      );
    }
    throw error;
  }
}