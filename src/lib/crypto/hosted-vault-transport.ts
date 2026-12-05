import {
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "./note-envelope";
import { VaultLockedError, type UnlockedVaultSession } from "./vault-session";

export function assertHostedPutCiphertext(params: {
  encryptionRequired: boolean;
  content: string;
}): void {
  if (!params.encryptionRequired) return;
  if (!isEncryptedNoteEnvelope(params.content)) {
    throw new Error("hosted_plaintext_rejected");
  }
}

export async function encryptHostedVaultBody(params: {
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
}): Promise<string> {
  return encryptNoteContent({
    vaultKey: params.session.vaultKey,
    keyId: params.session.keyId,
    userId: params.userId,
    path: params.path,
    plaintext: params.plaintext,
  });
}

export async function decryptHostedVaultBody(params: {
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  content: string;
}): Promise<string> {
  if (!isEncryptedNoteEnvelope(params.content)) {
    return params.content;
  }
  return decryptNoteContentWithKeyRing({
    keyRing: params.session.decryptKeyRing,
    userId: params.userId,
    path: params.path,
    envelope: params.content,
  });
}

export function requireUnlockedForEncryptedRead(
  content: string,
  unlocked: UnlockedVaultSession | null,
): void {
  if (isEncryptedNoteEnvelope(content) && !unlocked) {
    throw new VaultLockedError("Unlock vault encryption to read encrypted notes");
  }
}