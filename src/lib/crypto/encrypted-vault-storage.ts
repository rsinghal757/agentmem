import type { VaultStorage } from "@/types/vault";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "./note-envelope";
import { VaultLockedError, type UnlockedVaultSession } from "./vault-session";

export type VaultCryptoAccess = {
  encryptionEnabled: () => boolean;
  getUnlockedSession: () => UnlockedVaultSession | null;
};

/**
 * Transparent encrypt-on-write / decrypt-on-read decorator.
 * Legacy plaintext blobs are preserved until rewritten while encryption is enabled.
 */
export class EncryptedVaultStorage implements VaultStorage {
  constructor(
    private readonly inner: VaultStorage,
    private readonly access: VaultCryptoAccess,
  ) {}

  async read(userId: string, filePath: string): Promise<string | null> {
    const raw = await this.inner.read(userId, filePath);
    if (raw == null) return null;
    if (!isEncryptedNoteEnvelope(raw)) {
      return raw;
    }
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to read encrypted notes");
    }
    return decryptNoteContentWithKeyRing({
      keyRing: session.decryptKeyRing,
      userId,
      path: filePath,
      envelope: raw,
    });
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    if (!this.access.encryptionEnabled()) {
      await this.inner.write(userId, filePath, content);
      return;
    }
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to save notes");
    }
    const envelope = await encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId,
      path: filePath,
      plaintext: content,
    });
    await this.inner.write(userId, filePath, envelope);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    await this.inner.delete(userId, filePath);
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    return this.inner.list(userId, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    return this.inner.exists(userId, filePath);
  }

  /** Delegates to IndexedDB metadata for recent-note ordering (no decryption). */
  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const inner = this.inner as {
      listWithUpdatedAt?: (uid: string) => Promise<{ path: string; updatedAt: number }[]>;
    };
    if (typeof inner.listWithUpdatedAt !== "function") {
      throw new Error("underlying_storage_no_updated_at");
    }
    return inner.listWithUpdatedAt(userId);
  }

  getUnderlyingStorage(): VaultStorage {
    return this.inner;
  }

  /** Re-encrypt a stored envelope from a previous keyId (rotation helper). */
  async rewrapStoredEnvelope(params: {
    userId: string;
    path: string;
    oldVaultKey: Uint8Array;
    oldKeyId: string;
    newSession: UnlockedVaultSession;
  }): Promise<void> {
    const raw = await this.inner.read(params.userId, params.path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) {
      return;
    }
    const plaintext = await decryptNoteContent({
      vaultKey: params.oldVaultKey,
      expectedKeyId: params.oldKeyId,
      userId: params.userId,
      path: params.path,
      envelope: raw,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path: params.path,
      plaintext,
    });
    await this.inner.write(params.userId, params.path, envelope);
  }
}