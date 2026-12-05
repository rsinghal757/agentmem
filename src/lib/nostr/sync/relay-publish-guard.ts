import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import type { NoteRevision } from "@/types/vault";

/** Blocks relay publish when encryption is on but session locked or revision still stores envelopes. */
export function assertRevisionSafeForRelayPublish(revision: NoteRevision): void {
  const session = getVaultKeySession();
  if (session.hasWrappedKey() && !session.isUnlocked()) {
    throw new Error("vault_locked");
  }
  if (isEncryptedNoteEnvelope(revision.markdown)) {
    throw new Error("encrypted_revision_requires_unlock");
  }
}