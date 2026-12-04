import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUserId } from "@/lib/auth";
import { getAgentSettingsStorage } from "@/lib/agent/permissions/database-storage";
import { agentSettingsSchema } from "@/types/agent-permissions";
import { DEFAULT_AGENT_SETTINGS } from "@/lib/agent/permissions/defaults";

const patchBodySchema = agentSettingsSchema.partial().extend({
  policy: agentSettingsSchema.shape.policy.partial().optional(),
  contextDisclosure:
    agentSettingsSchema.shape.contextDisclosure.partial().optional(),
});

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const storage = getAgentSettingsStorage();
  const settings =
    (await storage.getSettings(userId)) ?? { ...DEFAULT_AGENT_SETTINGS };

  return NextResponse.json({ settings });
}

export async function PATCH(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const json: unknown = await request.json().catch(() => null);
  const parsed = patchBodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const storage = getAgentSettingsStorage();
  const current =
    (await storage.getSettings(userId)) ?? { ...DEFAULT_AGENT_SETTINGS };

  const nextSettings = agentSettingsSchema.parse({
    policy: { ...current.policy, ...parsed.data.policy },
    contextDisclosure: {
      ...current.contextDisclosure,
      ...parsed.data.contextDisclosure,
    },
  });

  try {
    const saved = await storage.saveSettings(userId, nextSettings);
    return NextResponse.json({ settings: saved });
  } catch (error) {
    return NextResponse.json(
      {
        error: "SAVE_FAILED",
        message:
          error instanceof Error
            ? error.message
            : "Could not save agent permission settings",
      },
      { status: 503 },
    );
  }
}