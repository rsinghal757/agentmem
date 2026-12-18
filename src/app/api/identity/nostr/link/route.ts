import { NextResponse } from "next/server";
import type { Event } from "nostr-tools";
import { requireHostedUserId } from "@/lib/auth";
import { completeNostrLink } from "@/lib/identity/nostr-link-service";

export async function POST(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: { event?: Event };
  try {
    body = (await request.json()) as { event?: Event };
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  if (!body.event) {
    return NextResponse.json({ error: "missing_event" }, { status: 400 });
  }

  try {
    const result = await completeNostrLink(userId, body.event);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "link_failed";
    const status = message === "challenge_user_mismatch" ? 403 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}