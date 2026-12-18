import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { getPolicyVaultStorage, getVaultStorage } from "@/lib/vault/storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";

/** GET /api/vault/revisions?noteId= — List revisions for a note */
export async function GET(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const noteId = new URL(request.url).searchParams.get("noteId");
  if (!noteId) {
    return NextResponse.json({ error: "noteId is required" }, { status: 400 });
  }

  const storage = getVaultStorage();
  if (!isRevisionCapableStorage(storage)) {
    return NextResponse.json(
      { error: "Revision history is not available for this storage backend" },
      { status: 501 },
    );
  }

  const head = await storage.getNoteHeadById(userId, noteId);
  if (!head) {
    return NextResponse.json({ error: "Note not found" }, { status: 404 });
  }

  const revisions = await storage.listRevisions(userId, noteId);
  return NextResponse.json({ noteId, head, revisions, count: revisions.length });
}

/** POST /api/vault/revisions — Restore a historical revision */
export async function POST(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as { revisionId?: string };
  if (!body.revisionId) {
    return NextResponse.json({ error: "revisionId is required" }, { status: 400 });
  }

  const storage = getPolicyVaultStorage(userId);
  if (!isRevisionCapableStorage(storage)) {
    return NextResponse.json(
      { error: "Revision history is not available for this storage backend" },
      { status: 501 },
    );
  }

  try {
    const head = await storage.restoreRevision(userId, body.revisionId);
    return NextResponse.json({ success: true, head });
  } catch (error) {
    if (error instanceof Error) {
      if (
        error.name === "HostedPlaintextVaultWriteError" ||
        error.name === "VaultEncryptedPlaintextOverwriteError" ||
        error.name === "VaultEncryptedEnvelopeKeyMismatchError"
      ) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
    }
    const message = error instanceof Error ? error.message : "Restore failed";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}