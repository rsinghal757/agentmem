import {
  generateVaultKeyMaterial,
  unwrapVaultKey,
  wrapVaultKey,
  type WrappedVaultKeyRecordV1,
} from "./vault-key";
import {
  clearWrappedVaultKey,
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
  type VaultKeyStorageDriver,
  writeVaultEncryptionEnabled,
  writeWrappedVaultKey,
} from "./vault-key-storage";

export class VaultLockedError extends Error {
  constructor(message = "Vault encryption session is locked") {
    super(message);
    this.name = "VaultLockedError";
  }
}

export type UnlockedVaultSession = {
  vaultKey: Uint8Array;
  vaultId: string;
  keyId: string;
};

/** In-memory vault key session (never persisted unwrapped). */
export class VaultKeySession {
  private unlocked: UnlockedVaultSession | null = null;

  constructor(private readonly driver: VaultKeyStorageDriver | null) {}

  isEncryptionEnabled(): boolean {
    if (!this.driver) return false;
    return readVaultEncryptionEnabled(this.driver);
  }

  hasWrappedKey(): boolean {
    if (!this.driver) return false;
    return readWrappedVaultKey(this.driver) != null;
  }

  getWrappedRecord(): WrappedVaultKeyRecordV1 | null {
    if (!this.driver) return null;
    return readWrappedVaultKey(this.driver);
  }

  isUnlocked(): boolean {
    return this.unlocked != null;
  }

  getUnlocked(): UnlockedVaultSession | null {
    return this.unlocked;
  }

  requireUnlocked(): UnlockedVaultSession {
    if (!this.unlocked) {
      throw new VaultLockedError();
    }
    return this.unlocked;
  }

  lock(): void {
    if (this.unlocked) {
      this.unlocked.vaultKey.fill(0);
    }
    this.unlocked = null;
  }

  async enableEncryption(params: {
    passphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    if (readWrappedVaultKey(this.driver)) {
      throw new Error("vault_encryption_already_enabled");
    }
    const material = generateVaultKeyMaterial();
    const record = await wrapVaultKey(material.vaultKey, params.passphrase, {
      vaultId: material.vaultId,
      keyId: material.keyId,
      acknowledgedLockout: params.acknowledgedLockout,
    });
    writeWrappedVaultKey(this.driver, record);
    writeVaultEncryptionEnabled(this.driver, true);
    this.unlocked = {
      vaultKey: material.vaultKey,
      vaultId: material.vaultId,
      keyId: material.keyId,
    };
  }

  async unlock(passphrase: string): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const record = readWrappedVaultKey(this.driver);
    if (!record) {
      throw new Error("vault_wrap_missing");
    }
    const vaultKey = await unwrapVaultKey(record, passphrase);
    this.lock();
    this.unlocked = {
      vaultKey,
      vaultId: record.vaultId,
      keyId: record.keyId,
    };
  }

  async changePassphrase(params: {
    currentPassphrase: string;
    newPassphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const record = readWrappedVaultKey(this.driver);
    if (!record) {
      throw new Error("vault_wrap_missing");
    }
    const vaultKey = await unwrapVaultKey(record, params.currentPassphrase);
    const newRecord = await wrapVaultKey(vaultKey, params.newPassphrase, {
      vaultId: record.vaultId,
      keyId: record.keyId,
      acknowledgedLockout: params.acknowledgedLockout,
    });
    vaultKey.fill(0);
    writeWrappedVaultKey(this.driver, newRecord);
    await this.unlock(params.newPassphrase);
  }

  /**
   * Generates a fresh vault key; caller must re-encrypt existing note envelopes with
   * {@link reencryptAllEnvelopesForNewKey} then zero `previousVaultKey`.
   */
  async rotateVaultKey(params: {
    currentPassphrase: string;
    newPassphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<{
    previousKeyId: string;
    newKeyId: string;
    previousVaultKey: Uint8Array;
    newSession: UnlockedVaultSession;
  }> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const record = readWrappedVaultKey(this.driver);
    if (!record) {
      throw new Error("vault_wrap_missing");
    }
    const previousKeyId = record.keyId;
    const previousVaultKey = await unwrapVaultKey(record, params.currentPassphrase);
    const material = generateVaultKeyMaterial();
    material.vaultId = record.vaultId;
    const newRecord = await wrapVaultKey(material.vaultKey, params.newPassphrase, {
      vaultId: material.vaultId,
      keyId: material.keyId,
      acknowledgedLockout: params.acknowledgedLockout,
    });
    writeWrappedVaultKey(this.driver, newRecord);
    this.lock();
    await this.unlock(params.newPassphrase);
    const newSession = this.requireUnlocked();
    return {
      previousKeyId,
      newKeyId: newRecord.keyId,
      previousVaultKey,
      newSession,
    };
  }

  /** Disables encryption flag only — does not delete wrapped key or re-encrypt notes. */
  disableEncryptionPreference(): void {
    if (!this.driver) return;
    writeVaultEncryptionEnabled(this.driver, false);
    this.lock();
  }

  clearAllLocalKeyMaterial(): void {
    if (!this.driver) return;
    clearWrappedVaultKey(this.driver);
    writeVaultEncryptionEnabled(this.driver, false);
    this.lock();
  }
}

let browserSession: VaultKeySession | null = null;

export function getVaultKeySession(): VaultKeySession {
  if (!browserSession) {
    const driver =
      typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
    browserSession = new VaultKeySession(driver);
  }
  return browserSession;
}

/** Test hook */
export function resetVaultKeySessionForTests(session: VaultKeySession | null = null): void {
  browserSession?.lock();
  browserSession = session;
}