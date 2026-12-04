import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { issueNostrLinkChallenge } from "@/lib/identity/nostr-link-service";

export async function POST() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const payload = await issueNostrLinkChallenge(userId);
  return NextResponse.json(payload);
}