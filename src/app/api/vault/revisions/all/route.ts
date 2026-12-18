import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { getVaultStorage } from "@/lib/vault/storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";

/** GET — all revision rows for the user (raw ciphertext for client-side sealing). */
export async function GET() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const storage = getVaultStorage();
  if (!isRevisionCapableStorage(storage)) {
    return NextResponse.json({ error: "revisions_not_supported" }, { status: 501 });
  }

  const revisions = await storage.listAllRevisionsForUser(userId);
  return NextResponse.json({ revisions, count: revisions.length });
}