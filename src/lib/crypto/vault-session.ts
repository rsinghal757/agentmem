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
import { notifyVaultSessionLocked } from "./vault-session-lock";
import type { VaultKeyRingEntry } from "./note-envelope";
import {
  clearPendingWrappedVaultKey,
  clearVaultRotationArtifacts,
  clearVaultRotationState,
  readPendingWrappedVaultKey,
  readVaultRotationState,
  writePendingWrappedVaultKey,
  writeVaultRotationState,
} from "./vault-rotation-storage";

export class VaultLockedError extends Error {
  constructor(message = "Vault encryption session is locked") {
    super(message);
    this.name = "VaultLockedError";
  }
}

export type UnlockedVaultSession = {
  /** Active write key. */
  vaultKey: Uint8Array;
  vaultId: string;
  keyId: string;
  /** All keys that may decrypt existing envelopes (rotation / pending). */
  decryptKeyRing: VaultKeyRingEntry[];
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

  hasPendingKeyRotation(): boolean {
    if (!this.driver) return false;
    return readVaultRotationState(this.driver) != null;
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

  private zeroUnlocked(): void {
    if (!this.unlocked) return;
    this.unlocked.vaultKey.fill(0);
    for (const entry of this.unlocked.decryptKeyRing) {
      entry.vaultKey.fill(0);
    }
    this.unlocked = null;
  }

  lock(): void {
    this.zeroUnlocked();
    notifyVaultSessionLocked();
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
    clearVaultRotationArtifacts(this.driver);
    this.zeroUnlocked();
    this.unlocked = {
      vaultKey: material.vaultKey,
      vaultId: material.vaultId,
      keyId: material.keyId,
      decryptKeyRing: [{ keyId: material.keyId, vaultKey: material.vaultKey }],
    };
  }

  private async tryUnwrap(
    record: WrappedVaultKeyRecordV1,
    passphrase: string,
  ): Promise<Uint8Array | null> {
    try {
      return await unwrapVaultKey(record, passphrase);
    } catch {
      return null;
    }
  }

  private async buildUnlockedFromPassphrase(
    passphrase: string,
    options?: { rotationPassphrase?: string },
  ): Promise<UnlockedVaultSession> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const activeRecord = readWrappedVaultKey(this.driver);
    if (!activeRecord) {
      throw new Error("vault_wrap_missing");
    }
    const ring: VaultKeyRingEntry[] = [];
    const activeKey = await this.tryUnwrap(activeRecord, passphrase);
    if (activeKey) {
      ring.push({ keyId: activeRecord.keyId, vaultKey: activeKey });
    }

    const pendingWrap = readPendingWrappedVaultKey(this.driver);
    const rotation = readVaultRotationState(this.driver);
    let pendingKey: Uint8Array | null = null;
    if (pendingWrap && rotation) {
      const pendingPassphrase = options?.rotationPassphrase ?? passphrase;
      pendingKey = await this.tryUnwrap(pendingWrap, pendingPassphrase);
      if (pendingKey) {
        ring.push({ keyId: rotation.newKeyId, vaultKey: pendingKey });
      }
    }

    if (ring.length === 0) {
      throw new Error("vault_passphrase_incorrect");
    }

    const writeEntry =
      rotation && pendingKey
        ? ring.find((e) => e.keyId === rotation.newKeyId) ?? ring[0]!
        : ring[0]!;

    return {
      vaultKey: writeEntry.vaultKey,
      vaultId: activeRecord.vaultId,
      keyId: writeEntry.keyId,
      decryptKeyRing: ring,
    };
  }

  async unlock(
    passphrase: string,
    options?: { rotationPassphrase?: string },
  ): Promise<void> {
    this.zeroUnlocked();
    this.unlocked = await this.buildUnlockedFromPassphrase(passphrase, options);
  }

  async changePassphrase(params: {
    currentPassphrase: string;
    newPassphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    if (this.hasPendingKeyRotation()) {
      throw new Error("vault_rotation_in_progress");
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
   * Begins key rotation: active wrap stays until {@link completeVaultKeyRotation}.
   * Pending wrap and rotation state are persisted for crash recovery.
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
    const activeRecord = readWrappedVaultKey(this.driver);
    if (!activeRecord) {
      throw new Error("vault_wrap_missing");
    }
    const previousKeyId = activeRecord.keyId;
    const previousVaultKey = await unwrapVaultKey(activeRecord, params.currentPassphrase);
    const material = generateVaultKeyMaterial();
    material.vaultId = activeRecord.vaultId;
    const pendingWrap = await wrapVaultKey(material.vaultKey, params.newPassphrase, {
      vaultId: material.vaultId,
      keyId: material.keyId,
      acknowledgedLockout: params.acknowledgedLockout,
    });
    writePendingWrappedVaultKey(this.driver, pendingWrap);
    writeVaultRotationState(this.driver, {
      version: 1,
      previousKeyId,
      newKeyId: material.keyId,
      startedAt: new Date().toISOString(),
    });
    const pendingKey = await unwrapVaultKey(pendingWrap, params.newPassphrase);
    material.vaultKey.fill(0);
    this.zeroUnlocked();
    const newSession: UnlockedVaultSession = {
      vaultKey: pendingKey,
      vaultId: activeRecord.vaultId,
      keyId: material.keyId,
      decryptKeyRing: [
        { keyId: previousKeyId, vaultKey: previousVaultKey },
        { keyId: material.keyId, vaultKey: pendingKey },
      ],
    };
    this.unlocked = newSession;
    return {
      previousKeyId,
      newKeyId: material.keyId,
      previousVaultKey,
      newSession,
    };
  }

  /** Promote pending wrap after all envelopes use {@link newKeyId}. */
  async completeVaultKeyRotation(passphrase: string): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const pendingWrap = readPendingWrappedVaultKey(this.driver);
    if (!pendingWrap) {
      return;
    }
    writeWrappedVaultKey(this.driver, pendingWrap);
    clearVaultRotationArtifacts(this.driver);
    await this.unlock(passphrase);
  }

  /** Abort rotation and keep the prior active wrap. */
  cancelVaultKeyRotation(): void {
    if (!this.driver) return;
    clearVaultRotationArtifacts(this.driver);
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
    clearVaultRotationArtifacts(this.driver);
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