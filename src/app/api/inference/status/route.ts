import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getInferenceRegistry } from "@/lib/inference/registry";
import { getInferencePreferencesStorage } from "@/lib/inference/preferences/storage";
import {
  InferenceResolveError,
  resolveInferenceForUser,
} from "@/lib/inference/resolve";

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
    return NextResponse.json({ allowed: true });
  } catch (error) {
    if (error instanceof InferenceResolveError) {
      return NextResponse.json({
        allowed: false,
        error: error.code,
        message: error.message,
        providerId: error.providerId,
        settingsUrl: "/settings/inference",
      });
    }
    throw error;
  }
}