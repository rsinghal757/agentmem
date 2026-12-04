import type { VaultStorage } from "@/types/vault";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "./note-envelope";
import type { UnlockedVaultSession } from "./vault-session";

export async function readRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<string | null> {
  const rawReader = storage as VaultStorage & {
    getUnderlyingStorage?: () => VaultStorage;
  };
  const underlying = rawReader.getUnderlyingStorage?.() ?? storage;
  const inner = underlying as VaultStorage & {
    readCiphertext?: (uid: string, p: string) => Promise<string | null>;
  };
  if (typeof inner.readCiphertext === "function") {
    return inner.readCiphertext(userId, path);
  }
  return underlying.read(userId, path);
}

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
    const raw = await readRawVaultBlob(params.storage, params.userId, path);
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