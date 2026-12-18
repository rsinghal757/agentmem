import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultStorage } from "@/lib/vault/storage";

/** PUT — atomic compare-and-set on hosted revision ciphertext. */
export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    revisionId?: string;
    expectedMarkdown?: string;
    nextMarkdown?: string;
  };
  if (
    !body.revisionId ||
    typeof body.expectedMarkdown !== "string" ||
    typeof body.nextMarkdown !== "string"
  ) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (!isEncryptedNoteEnvelope(body.nextMarkdown)) {
    return NextResponse.json({ error: "encrypted_envelope_required" }, { status: 400 });
  }

  const storage = getVaultStorage() as {
    compareAndSetRevisionMarkdown?: (
      uid: string,
      revisionId: string,
      expected: string,
      next: string,
    ) => Promise<"written" | "conflict" | "deleted" | "missing">;
  };
  if (typeof storage.compareAndSetRevisionMarkdown !== "function") {
    return NextResponse.json({ error: "cas_not_supported" }, { status: 501 });
  }

  const outcome = await storage.compareAndSetRevisionMarkdown(
    userId,
    body.revisionId,
    body.expectedMarkdown,
    body.nextMarkdown,
  );
  return NextResponse.json({ outcome });
}