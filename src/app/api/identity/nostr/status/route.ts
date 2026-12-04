import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getNostrLinkStatus } from "@/lib/identity/nostr-link-service";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const status = await getNostrLinkStatus(userId);
  return NextResponse.json(status);
}