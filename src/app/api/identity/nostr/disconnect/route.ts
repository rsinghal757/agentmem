import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { unlinkNostrIdentity } from "@/lib/identity/nostr-link-service";

export async function POST() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  await unlinkNostrIdentity(userId);
  return NextResponse.json({ ok: true });
}