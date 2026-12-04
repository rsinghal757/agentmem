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

export async function GET(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const localVaultMode =
    new URL(request.url).searchParams.get("vaultMode") === "local";

  try {
    await resolveInferenceForUser(
      userId,
      getInferenceRegistry(),
      getInferencePreferencesStorage(),
      { localVaultMode },
    );
    return withAgentMaxStepsHeaders(
      NextResponse.json({ allowed: true, ...agentMaxStepsResponseFields() }),
    );
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      return withAgentMaxStepsHeaders(
        NextResponse.json({
          allowed: false,
          error: error.code,
          message: error.message,
          providerId: error.providerId,
          settingsUrl: "/settings/inference",
          ...agentMaxStepsResponseFields(),
        }),
      );
    }
    throw error;
  }
}