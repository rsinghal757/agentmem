import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultStorage } from "@/lib/vault/storage";
import { normalizeVaultPath } from "@/lib/vault/paths";

/** PUT — atomic compare-and-set on hosted note head ciphertext (zero-knowledge sealing). */
export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    path?: string;
    expectedContent?: string;
    nextContent?: string;
  };
  if (
    !body.path ||
    typeof body.expectedContent !== "string" ||
    typeof body.nextContent !== "string"
  ) {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  if (!isEncryptedNoteEnvelope(body.nextContent)) {
    return NextResponse.json({ error: "encrypted_envelope_required" }, { status: 400 });
  }

  const storage = getVaultStorage() as {
    compareAndSetNoteContent?: (
      uid: string,
      path: string,
      expected: string,
      next: string,
    ) => Promise<"written" | "conflict" | "deleted" | "missing">;
  };
  if (typeof storage.compareAndSetNoteContent !== "function") {
    return NextResponse.json({ error: "cas_not_supported" }, { status: 501 });
  }

  const outcome = await storage.compareAndSetNoteContent(
    userId,
    normalizeVaultPath(body.path),
    body.expectedContent,
    body.nextContent,
  );
  return NextResponse.json({ outcome });
}