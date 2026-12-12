import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";

export type HostedNoteSealRow = {
  content: string;
  title: string | null;
  tags: string | null;
  searchBody: string | null;
  embeddingJson: string | null;
};

/** True when hosted note body and derived metadata contain no plaintext leaks. */
export function isHostedNoteRowSealed(row: HostedNoteSealRow): boolean {
  if (!isEncryptedNoteEnvelope(row.content)) {
    return false;
  }
  if (row.title?.trim()) return false;
  if (row.tags?.trim()) return false;
  if (row.searchBody?.trim()) return false;
  if (row.embeddingJson?.trim()) return false;
  return true;
}

export class HostedPlaintextPurgeBlockedError extends Error {
  readonly code = "hosted_notes_unsealed" as const;
  readonly unsealedNoteCount: number;
  readonly unsealedRevisionCount: number;

  constructor(params: { unsealedNoteCount: number; unsealedRevisionCount: number }) {
    super("hosted_notes_unsealed");
    this.name = "HostedPlaintextPurgeBlockedError";
    this.unsealedNoteCount = params.unsealedNoteCount;
    this.unsealedRevisionCount = params.unsealedRevisionCount;
  }
}