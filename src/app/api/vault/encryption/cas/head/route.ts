import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import type { VaultDualBlobCasOutcome } from "@/lib/crypto/vault-raw-blob-cas";
import { getVaultStorage } from "@/lib/vault/storage";
import { normalizeVaultPath } from "@/lib/vault/paths";

/**
 * PUT — atomic compare-and-set on hosted note head + revision ciphertext
 * (zero-knowledge v2 reseal). Both blobs succeed or neither commits.
 */
export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    path?: string;
    revisionId?: string;
    expectedContent?: string;
    nextContent?: string;
  };
  if (
    !body.path ||
    !body.revisionId ||
    typeof body.expectedContent !== "string" ||
    typeof body.nextContent !== "string"
  ) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (!isEncryptedNoteEnvelope(body.nextContent)) {
    return NextResponse.json({ error: "encrypted_envelope_required" }, { status: 400 });
  }

  const storage = getVaultStorage() as {
    compareAndSetNoteAndRevision?: (
      uid: string,
      path: string,
      revisionId: string,
      expected: string,
      next: string,
    ) => Promise<VaultDualBlobCasOutcome>;
  };
  if (typeof storage.compareAndSetNoteAndRevision !== "function") {
    return NextResponse.json({ error: "cas_not_supported" }, { status: 501 });
  }

  const outcome = await storage.compareAndSetNoteAndRevision(
    userId,
    normalizeVaultPath(body.path),
    body.revisionId,
    body.expectedContent,
    body.nextContent,
  );

  if (outcome.status !== "written") {
    return NextResponse.json({ outcome, error: "cas_precondition_failed" }, { status: 409 });
  }
  return NextResponse.json({ outcome });
}
