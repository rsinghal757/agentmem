import type { VaultStorage } from "@/types/vault";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeKeyId,
} from "./note-envelope";
import type { UnlockedVaultSession } from "./vault-session";

export function getUnderlyingVaultStorage(storage: VaultStorage): VaultStorage {
  const withUnderlying = storage as VaultStorage & {
    getUnderlyingStorage?: () => VaultStorage;
  };
  return withUnderlying.getUnderlyingStorage?.() ?? storage;
}

export async function readRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<string | null> {
  const underlying = getUnderlyingVaultStorage(storage);
  const inner = underlying as VaultStorage & {
    readCiphertext?: (uid: string, p: string) => Promise<string | null>;
  };
  if (typeof inner.readCiphertext === "function") {
    return inner.readCiphertext(userId, path);
  }
  return underlying.read(userId, path);
}

/** Persist ciphertext without the EncryptedVaultStorage decorator (rotation / revert). */
export async function writeRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
  blob: string,
): Promise<void> {
  await getUnderlyingVaultStorage(storage).write(userId, path, blob);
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

    const envelopeKeyId = peekEnvelopeKeyId(raw);
    if (envelopeKeyId === params.newSession.keyId) {
      continue;
    }

    const plaintext =
      envelopeKeyId === params.oldKeyId
        ? await decryptNoteContent({
            vaultKey: params.oldVaultKey,
            expectedKeyId: params.oldKeyId,
            userId: params.userId,
            path,
            envelope: raw,
          })
        : await decryptNoteContentWithKeyRing({
            keyRing: params.newSession.decryptKeyRing,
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
    await writeRawVaultBlob(params.storage, params.userId, path, envelope);
    count += 1;
  }
  return count;
}

/** Roll envelopes from a pending rotation key back to the active key (cancel rotation). */
export async function revertEnvelopesToPreviousKey(params: {
  storage: VaultStorage;
  userId: string;
  paths: string[];
  previousKeyId: string;
  pendingKeyId: string;
  previousVaultKey: Uint8Array;
  pendingVaultKey: Uint8Array;
}): Promise<number> {
  let count = 0;
  for (const path of params.paths) {
    const raw = await readRawVaultBlob(params.storage, params.userId, path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) continue;
    if (peekEnvelopeKeyId(raw) !== params.pendingKeyId) continue;

    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: [
        {
          keyId: params.pendingKeyId,
          vaultKey: params.pendingVaultKey,
        },
      ],
      userId: params.userId,
      path,
      envelope: raw,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.previousVaultKey,
      keyId: params.previousKeyId,
      userId: params.userId,
      path,
      plaintext,
    });
    await writeRawVaultBlob(params.storage, params.userId, path, envelope);
    count += 1;
  }
  return count;
}