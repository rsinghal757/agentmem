import { NextResponse } from "next/server";
import { z } from "zod";
import { requireHostedUserId } from "@/lib/auth";
import { relaySettingsSchema } from "@/lib/nostr/relay/relay-settings";
import {
  getHostedRelaySettings,
  upsertHostedRelaySettings,
} from "@/lib/identity/nostr-relay-settings-service";

const putBodySchema = z.object({
  syncEnabled: z.boolean(),
  relayUrls: z.array(z.string()).max(12),
});

export async function GET() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const settings = await getHostedRelaySettings(userId);
  return NextResponse.json(settings);
}

export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = putBodySchema.safeParse(await request.json());
  if (!body.success) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const settings = relaySettingsSchema.parse({
    version: 1,
    syncEnabled: body.data.syncEnabled,
    relayUrls: body.data.relayUrls,
  });
  const saved = await upsertHostedRelaySettings(userId, settings);
  return NextResponse.json(saved);
}