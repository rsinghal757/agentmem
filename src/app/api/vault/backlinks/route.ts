import { NextRequest, NextResponse } from "next/server";
import { getBacklinks } from "@/lib/vault/graph";
import { getVaultStorage } from "@/lib/vault/storage";
import { requireHostedUserId } from "@/lib/auth";

/** GET /api/vault/backlinks?path=… — inbound links for a note */
export async function GET(request: NextRequest) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const path = request.nextUrl.searchParams.get("path")?.trim();
  if (!path) {
    return NextResponse.json({ error: "path is required" }, { status: 400 });
  }

  try {
    const backlinks = await getBacklinks(userId, path, getVaultStorage());
    return NextResponse.json({ backlinks });
  } catch (error) {
    console.error("[Vault Backlinks] Error:", error);
    return NextResponse.json(
      { error: "Failed to load backlinks" },
      { status: 500 },
    );
  }
}
