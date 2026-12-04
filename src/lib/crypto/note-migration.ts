import type { VaultStorage } from "@/types/vault";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "./note-envelope";
import type { UnlockedVaultSession } from "./vault-session";

export async function reencryptAllEnvelopesForNewKey(params: {
  storage: VaultStorage;
  userId: string;
  paths: string[];
  oldVaultKey: Uint8Array;
  oldKeyId: string;
  newSession: UnlockedVaultSession;
}): Promise<number> {
  let count = 0;
  for (const path of params.paths) {
    const raw = await params.storage.read(params.userId, path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) continue;
    const plaintext = await decryptNoteContent({
      vaultKey: params.oldVaultKey,
      expectedKeyId: params.oldKeyId,
      userId: params.userId,
      path,
      envelope: raw,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await params.storage.write(params.userId, path, envelope);
    count += 1;
  }
  return count;
}