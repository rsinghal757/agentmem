import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { getVaultStorage } from "@/lib/vault/storage";

/** GET — counts of hosted note bodies / revisions still holding plaintext. */
export async function GET() {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const storage = getVaultStorage() as {
    countUnsealedHostedNotesForUser?: (
      uid: string,
    ) => Promise<{ unsealedNotes: number; plaintextRevisions: number }>;
  };
  if (typeof storage.countUnsealedHostedNotesForUser !== "function") {
    return NextResponse.json({ unsealedNotes: 0, plaintextRevisions: 0 });
  }

  const counts = await storage.countUnsealedHostedNotesForUser(userId);
  return NextResponse.json(counts);
}