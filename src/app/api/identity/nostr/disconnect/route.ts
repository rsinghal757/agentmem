import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { unlinkNostrIdentity } from "@/lib/identity/nostr-link-service";

export async function POST() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  await unlinkNostrIdentity(userId);
  return NextResponse.json({ ok: true });
}