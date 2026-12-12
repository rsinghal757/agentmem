import {
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import {
  generateVaultKeyMaterial,
  parseWrappedVaultKeyRecord,
  unwrapVaultKey,
  wrapVaultKey,
  type WrappedVaultKeyRecord,
  wrappedVaultKeyNeedsUpgrade,
} from "./vault-key";
import {
  clearWrappedVaultKey,
  commitInitialWrappedVaultKeyIfAbsent,
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
  type VaultKeyStorageDriver,
  writeVaultEncryptionEnabled,
  writeWrappedVaultKey,
} from "./vault-key-storage";
import { withVaultKeyMutationLock } from "./vault-crypto-setup-lock";
import { notifyVaultSessionLocked } from "./vault-session-lock";
import { broadcastVaultSessionSync } from "./vault-session-sync";
import { bumpVaultLockEpochForLocalUnlockRemount } from "./vault-session-lock";
import type { VaultKeyRingEntry } from "./note-envelope";
import {
  clearPendingWrappedVaultKey,
  clearVaultRotationArtifacts,
  readPendingWrappedVaultKey,
  readVaultRotationState,
  writePendingWrappedVaultKey,
  writeVaultRotationState,
} from "./vault-rotation-storage";
import { revertAllPendingKeyEnvelopes } from "./note-migration";
import {
  resetVaultRotationCancelCoordinatorForTests,
  runVaultRotationCancelBarrier,
} from "./vault-rotation-cancel-coordinator";
import {
  setAfterMigrateDecryptHookForTests,
  setBeforeRevertRoundHookForTests,
} from "./note-migration";
import type { VaultStorage } from "@/types/vault";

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

let beforeInitialWrappedKeyCommitHookForTests: (() => void | Promise<void>) | null = null;
let afterUnwrapBeforeUnlockInstallHookForTests: (() => void | Promise<void>) | null = null;
let beforeAdoptUnlockedSessionHookForTests: (() => void | Promise<void>) | null = null;

/** Test hook — pause enableEncryption after wrap, before CAS commit. */
export function setBeforeInitialWrappedKeyCommitHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeInitialWrappedKeyCommitHookForTests = hook;
}

/** Test hook — pause unlock after unwrap, before installing session. */
export function setAfterUnwrapBeforeUnlockInstallHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  afterUnwrapBeforeUnlockInstallHookForTests = hook;
}

/** Test hook — pause immediately before adoptUnlockedSession (enable / unlock / rotation). */
export function setBeforeAdoptUnlockedSessionHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeAdoptUnlockedSessionHookForTests = hook;
}

export function zeroUnlockedVaultSessionMaterial(session: UnlockedVaultSession): void {
  session.vaultKey.fill(0);
  for (const entry of session.decryptKeyRing) {
    entry.vaultKey.fill(0);
  }
}

/** In-memory vault key session (never persisted unwrapped). */
export class VaultKeySession {
  private unlocked: UnlockedVaultSession | null = null;
  private cryptoEpoch = 0;

  constructor(private readonly driver: VaultKeyStorageDriver | null) {}

  getCryptoEpoch(): number {
    return this.cryptoEpoch;
  }

  isEncryptionEnabled(): boolean {
    if (!this.driver) return false;
    const hasWrap = readWrappedVaultKey(this.driver) != null;
    if (!hasWrap) return false;
    return readVaultEncryptionEnabled(this.driver);
  }

  /** At-rest encryption requires a persisted wrap and the enabled preference. */
  shouldEncryptWrites(): boolean {
    return this.isEncryptionEnabled();
  }

  hasWrappedKey(): boolean {
    if (!this.driver) return false;
    return readWrappedVaultKey(this.driver) != null;
  }

  getWrappedRecord(): WrappedVaultKeyRecord | null {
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
    zeroUnlockedVaultSessionMaterial(this.unlocked);
    this.unlocked = null;
    this.cryptoEpoch += 1;
  }

  private adoptUnlockedSession(session: UnlockedVaultSession): void {
    this.unlocked = session;
    this.cryptoEpoch += 1;
  }

  private async adoptExistingWrappedKey(passphrase: string): Promise<void> {
    writeVaultEncryptionEnabled(this.driver!, true);
    await this.unlock(passphrase);
    broadcastVaultSessionSync({ type: "encryption_enabled" });
  }

  private async guardedAdoptUnlockedSession(
    epochAfterClear: number,
    session: UnlockedVaultSession,
  ): Promise<void> {
    if (beforeAdoptUnlockedSessionHookForTests) {
      await beforeAdoptUnlockedSessionHookForTests();
    }
    if (this.cryptoEpoch !== epochAfterClear) {
      zeroUnlockedVaultSessionMaterial(session);
      throw new VaultLockedError("Vault encryption session changed during operation");
    }
    this.adoptUnlockedSession(session);
  }

  lock(): void {
    if (this.unlocked) {
      this.zeroUnlocked();
    } else {
      this.cryptoEpoch += 1;
    }
    notifyVaultSessionLocked();
    broadcastVaultSessionSync({ type: "lock" });
  }

  /** Cross-tab lock: zero in-memory key material without rebroadcasting. */
  lockFromPeerTab(): void {
    if (this.unlocked) {
      this.zeroUnlocked();
    } else {
      this.cryptoEpoch += 1;
    }
  }

  async enableEncryption(params: {
    passphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    await withVaultKeyMutationLock(async () => {
      if (readWrappedVaultKey(this.driver!)) {
        await this.adoptExistingWrappedKey(params.passphrase);
        return;
      }
      const material = generateVaultKeyMaterial();
      const record = await wrapVaultKey(material.vaultKey, params.passphrase, {
        vaultId: material.vaultId,
        keyId: material.keyId,
        acknowledgedLockout: params.acknowledgedLockout,
      });
      if (beforeInitialWrappedKeyCommitHookForTests) {
        await beforeInitialWrappedKeyCommitHookForTests();
      }
      if (readWrappedVaultKey(this.driver!)) {
        material.vaultKey.fill(0);
        await this.adoptExistingWrappedKey(params.passphrase);
        return;
      }
      if (!commitInitialWrappedVaultKeyIfAbsent(this.driver!, record)) {
        material.vaultKey.fill(0);
        await this.adoptExistingWrappedKey(params.passphrase);
        return;
      }
      clearVaultRotationArtifacts(this.driver!);
      broadcastVaultSessionSync({ type: "encryption_enabled" });
      this.zeroUnlocked();
      const epochAfterClear = this.cryptoEpoch;
      const session: UnlockedVaultSession = {
        vaultKey: material.vaultKey,
        vaultId: material.vaultId,
        keyId: material.keyId,
        decryptKeyRing: [{ keyId: material.keyId, vaultKey: material.vaultKey }],
      };
      await this.guardedAdoptUnlockedSession(epochAfterClear, session);
    });
  }

  private async tryUnwrap(
    record: WrappedVaultKeyRecord,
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

  private async maybeUpgradeStoredWrap(
    passphrase: string,
    activeKey: Uint8Array,
    activeRecord: WrappedVaultKeyRecord,
  ): Promise<void> {
    if (!this.driver || !wrappedVaultKeyNeedsUpgrade(activeRecord)) {
      return;
    }
    await withVaultKeyMutationLock(async () => {
      const latest = readWrappedVaultKey(this.driver!);
      if (!latest || latest.keyId !== activeRecord.keyId) {
        return;
      }
      if (!wrappedVaultKeyNeedsUpgrade(latest)) {
        return;
      }
      const upgraded = await wrapVaultKey(activeKey, passphrase, {
        vaultId: latest.vaultId,
        keyId: latest.keyId,
        acknowledgedLockout: true,
      });
      writeWrappedVaultKey(this.driver!, upgraded);
    });
  }

  async unlock(
    passphrase: string,
    options?: { rotationPassphrase?: string },
  ): Promise<void> {
    this.zeroUnlocked();
    const epochAfterClear = this.cryptoEpoch;
    let built: UnlockedVaultSession | null = null;
    try {
      built = await this.buildUnlockedFromPassphrase(passphrase, options);
      if (this.driver) {
        const activeRecord = readWrappedVaultKey(this.driver);
        if (activeRecord && built) {
          const activeKeyEntry = built.decryptKeyRing.find(
            (entry) => entry.keyId === activeRecord.keyId,
          );
          if (activeKeyEntry) {
            await this.maybeUpgradeStoredWrap(
              passphrase,
              activeKeyEntry.vaultKey,
              activeRecord,
            );
          }
        }
      }
      if (afterUnwrapBeforeUnlockInstallHookForTests) {
        await afterUnwrapBeforeUnlockInstallHookForTests();
      }
      await this.guardedAdoptUnlockedSession(epochAfterClear, built);
      built = null;
      broadcastVaultSessionSync({ type: "unlocked" });
      bumpVaultLockEpochForLocalUnlockRemount();
    } catch (error) {
      if (built) {
        zeroUnlockedVaultSessionMaterial(built);
      }
      throw error;
    }
  }

  async changePassphrase(params: {
    currentPassphrase: string;
    newPassphrase: string;
    acknowledgedLockout: boolean;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    await withVaultKeyMutationLock(async () => {
      if (this.hasPendingKeyRotation()) {
        throw new Error("vault_rotation_in_progress");
      }
      const record = readWrappedVaultKey(this.driver!);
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
      writeWrappedVaultKey(this.driver!, newRecord);
      broadcastVaultSessionSync({ type: "passphrase_changed" });
    });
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
    return withVaultKeyMutationLock(async () => {
    const activeRecord = readWrappedVaultKey(this.driver!);
    if (!activeRecord) {
      throw new Error("vault_wrap_missing");
    }
    if (this.hasPendingKeyRotation() || readPendingWrappedVaultKey(this.driver!)) {
      throw new Error("vault_rotation_already_pending");
    }
    const previousKeyId = activeRecord.keyId;
    const previousVaultKeyRaw = await unwrapVaultKey(activeRecord, params.currentPassphrase);
    const previousVaultKey = new Uint8Array(previousVaultKeyRaw);
    previousVaultKeyRaw.fill(0);
    const material = generateVaultKeyMaterial();
    material.vaultId = activeRecord.vaultId;
    const pendingWrap = await wrapVaultKey(material.vaultKey, params.newPassphrase, {
      vaultId: material.vaultId,
      keyId: material.keyId,
      acknowledgedLockout: params.acknowledgedLockout,
    });
    writePendingWrappedVaultKey(this.driver!, pendingWrap);
    writeVaultRotationState(this.driver!, {
      version: 1,
      previousKeyId,
      newKeyId: material.keyId,
      startedAt: new Date().toISOString(),
    });
    broadcastVaultSessionSync({ type: "rotation_started" });
    const pendingKeyRaw = await unwrapVaultKey(pendingWrap, params.newPassphrase);
    const pendingKey = new Uint8Array(pendingKeyRaw);
    pendingKeyRaw.fill(0);
    material.vaultKey.fill(0);
    this.zeroUnlocked();
    const epochAfterClear = this.cryptoEpoch;
    const newSession: UnlockedVaultSession = {
      vaultKey: pendingKey,
      vaultId: activeRecord.vaultId,
      keyId: material.keyId,
      decryptKeyRing: [
        { keyId: previousKeyId, vaultKey: new Uint8Array(previousVaultKey) },
        { keyId: material.keyId, vaultKey: new Uint8Array(pendingKey) },
      ],
    };
    await this.guardedAdoptUnlockedSession(epochAfterClear, newSession);
    return {
      previousKeyId,
      newKeyId: material.keyId,
      previousVaultKey,
      newSession,
    };
    });
  }

  /** Promote pending wrap after all envelopes use {@link newKeyId}. */
  async completeVaultKeyRotation(passphrase: string): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    await withVaultKeyMutationLock(async () => {
      const pendingWrap = readPendingWrappedVaultKey(this.driver!);
      if (!pendingWrap) {
        return;
      }
      const active = readWrappedVaultKey(this.driver!);
      if (!active) {
        throw new Error("vault_wrap_missing");
      }
      writeWrappedVaultKey(this.driver!, pendingWrap);
      clearVaultRotationArtifacts(this.driver!);
      broadcastVaultSessionSync({ type: "rotation_completed" });
    });
    await this.unlock(passphrase);
  }

  /**
   * Abort a pending rotation: re-wrap any notes already migrated to the pending key
   * back to the active key, clear pending artifacts, and restore the active write key.
   */
  async cancelVaultKeyRotation(params: {
    userId: string;
    storage: VaultStorage;
    activePassphrase: string;
    rotationPassphrase?: string;
  }): Promise<void> {
    if (!this.driver) return;
    const rotation = readVaultRotationState(this.driver);
    const pendingWrap = readPendingWrappedVaultKey(this.driver);
    if (!rotation || !pendingWrap) {
      return;
    }

    await runVaultRotationCancelBarrier(async () =>
      withVaultKeyMutationLock(async () => {
        const rotationNow = readVaultRotationState(this.driver!);
        const pendingNow = readPendingWrappedVaultKey(this.driver!);
        if (!rotationNow || !pendingNow) {
          return;
        }

        if (!this.isUnlocked()) {
          await this.unlock(params.activePassphrase, {
            rotationPassphrase: params.rotationPassphrase,
          });
        }
        const unlocked = this.requireUnlocked();

        const previousEntry = unlocked.decryptKeyRing.find(
          (e) => e.keyId === rotationNow.previousKeyId,
        );
        const pendingEntry = unlocked.decryptKeyRing.find(
          (e) => e.keyId === rotationNow.newKeyId,
        );
        if (!previousEntry || !pendingEntry) {
          throw new Error("vault_rotation_cancel_requires_unlock");
        }

        await revertAllPendingKeyEnvelopes({
          storage: params.storage,
          userId: params.userId,
          previousKeyId: rotationNow.previousKeyId,
          pendingKeyId: rotationNow.newKeyId,
          previousVaultKey: previousEntry.vaultKey,
          pendingVaultKey: pendingEntry.vaultKey,
        });

        clearVaultRotationArtifacts(this.driver!);
        broadcastVaultSessionSync({ type: "rotation_cancelled" });
        this.zeroUnlocked();
        await this.unlock(params.activePassphrase);
      }),
    );
  }

  /** Disables encryption flag only — does not delete wrapped key or re-encrypt notes. */
  disableEncryptionPreference(): void {
    if (!this.driver) return;
    writeVaultEncryptionEnabled(this.driver, false);
    broadcastVaultSessionSync({ type: "encryption_disabled" });
    this.lock();
  }

  clearAllLocalKeyMaterial(): void {
    if (!this.driver) return;
    clearWrappedVaultKey(this.driver);
    clearVaultRotationArtifacts(this.driver);
    writeVaultEncryptionEnabled(this.driver, false);
    this.lock();
  }

  /**
   * Fresh-device / multi-device recovery: import an exported wrapped vault key JSON,
   * verify the passphrase by unwrapping, persist scoped to this session driver, and unlock.
   */
  async importWrappedKey(params: {
    wrappedKeyJson: string;
    passphrase: string;
  }): Promise<void> {
    if (!this.driver) {
      throw new Error("vault_storage_unavailable");
    }
    const candidate = parseWrappedVaultKeyRecord(params.wrappedKeyJson);
    if (!candidate) {
      throw new Error("vault_wrap_invalid");
    }
    // Verify passphrase before mutating local storage.
    const verifiedKey = await unwrapVaultKey(candidate, params.passphrase);
    verifiedKey.fill(0);

    await withVaultKeyMutationLock(async () => {
      const existing = readWrappedVaultKey(this.driver!);
      if (existing) {
        if (existing.keyId !== candidate.keyId || existing.vaultId !== candidate.vaultId) {
          throw new Error("vault_wrap_already_present");
        }
        return;
      }
      writeWrappedVaultKey(this.driver!, candidate);
      writeVaultEncryptionEnabled(this.driver!, true);
      clearVaultRotationArtifacts(this.driver!);
      broadcastVaultSessionSync({ type: "encryption_enabled" });
    });
    await this.unlock(params.passphrase);
  }
}

let browserSession: VaultKeySession | null = null;
let browserSessionOwnerUserId: string | null | undefined = undefined;
let testSessionOverride = false;

function resolveSessionDriverForActiveAccount(): {
  driver: VaultKeyStorageDriver | null;
  ownerUserId: string | null;
} {
  const ownerUserId = getActiveAccountUserId();
  if (ownerUserId) {
    return {
      driver: getActiveAccountStorageDriver(),
      ownerUserId,
    };
  }
  // Signed out: no driver so wrapped keys / unlock state cannot leak across accounts.
  // Unit tests that need a driver should call resetVaultKeySessionForTests(...).
  return { driver: null, ownerUserId: null };
}

export function getVaultKeySession(): VaultKeySession {
  if (testSessionOverride && browserSession) {
    return browserSession;
  }
  const { driver, ownerUserId } = resolveSessionDriverForActiveAccount();
  if (
    browserSession &&
    browserSessionOwnerUserId === ownerUserId &&
    !testSessionOverride
  ) {
    return browserSession;
  }
  if (browserSession && browserSessionOwnerUserId !== ownerUserId) {
    browserSession.lock();
  }
  browserSession = new VaultKeySession(driver);
  browserSessionOwnerUserId = ownerUserId;
  return browserSession;
}

/** Lock and drop the browser vault key session (account teardown). */
export function lockVaultKeySessionForAccountTeardown(): void {
  if (testSessionOverride) {
    browserSession?.lock();
    return;
  }
  browserSession?.lock();
  browserSession = new VaultKeySession(null);
  browserSessionOwnerUserId = null;
}

/** Test hook */
export function resetVaultKeySessionForTests(session: VaultKeySession | null = null): void {
  resetVaultRotationCancelCoordinatorForTests();
  setBeforeRevertRoundHookForTests(null);
  setAfterMigrateDecryptHookForTests(null);
  browserSession?.lock();
  browserSession = session;
  testSessionOverride = session != null;
  browserSessionOwnerUserId = undefined;
}