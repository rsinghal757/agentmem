import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import {
  VAULT_LOCK_EPOCH_STORAGE_KEY,
  getVaultLockEpoch,
  resetVaultLockEpochForTests,
} from "./vault-session-lock";
import {
  VAULT_SESSION_SYNC_STORAGE_KEY,
  applyVaultSessionSyncMessage,
  handleVaultLockEpochStorageEvent,
  handleVaultSessionSyncStorageValue,
  resetVaultSessionSyncForTests,
} from "./vault-session-sync";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { VaultLockedError } from "./vault-session";
import {
  bumpVaultLockEpochForLocalRemount,
} from "./vault-session-lock";
import { testVaultSessionSyncMessage } from "./vault-session-sync-helpers";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";

function sharedLocalStorage() {
  const driver = new Map<string, string>();
  const ls = {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: ls,
    configurable: true,
    writable: true,
  });
  return { driver, ls };
}

describe("vault session cross-tab sync", () => {
  const userId = "cross-tab-user";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultLockEpochForTests();
    resetVaultSessionSyncForTests();
  });

  test("peer tab clears unlocked session on cross-tab lock", async () => {
    const { ls } = sharedLocalStorage();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);

    await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await tabB.unlock("pw");
    expect(tabB.getUnlocked()).not.toBeNull();

    const epochBefore = getVaultLockEpoch();
    tabA.lock();
    expect(getVaultLockEpoch()).toBeGreaterThan(epochBefore);

    handleVaultLockEpochStorageEvent();
    const lockPayload = JSON.parse(ls.getItem(VAULT_SESSION_SYNC_STORAGE_KEY)!);
    applyVaultSessionSyncMessage({
      ...lockPayload,
      tabId: "other-tab-peer",
      id: `peer-${lockPayload.id}`,
    });

    expect(tabB.getUnlocked()).toBeNull();
  });

  test("peer tab locks when rotation completes in another tab", async () => {
    const { ls } = sharedLocalStorage();
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);

    await tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    expect(tabB.getUnlocked()).not.toBeNull();

    ls.setItem(
      VAULT_SESSION_SYNC_STORAGE_KEY,
      JSON.stringify(testVaultSessionSyncMessage("rotation_completed")),
    );
    handleVaultSessionSyncStorageValue(ls.getItem(VAULT_SESSION_SYNC_STORAGE_KEY));

    expect(tabB.getUnlocked()).toBeNull();
  });

  test("locked peer cannot decrypt until re-unlock", async () => {
    const { ls } = sharedLocalStorage();
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);

    const storageB = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tabB));

    await tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storageB.write(userId, "secret.md", "plaintext-body");
    expect(await storageB.read(userId, "secret.md")).toBe("plaintext-body");

    tabA.lock();
    handleVaultLockEpochStorageEvent();
    const lockPayload = JSON.parse(ls.getItem(VAULT_SESSION_SYNC_STORAGE_KEY)!);
    applyVaultSessionSyncMessage({
      ...lockPayload,
      tabId: "other-tab-peer",
      id: `peer-${lockPayload.id}`,
    });

    await expect(storageB.read(userId, "secret.md")).rejects.toBeInstanceOf(VaultLockedError);
    expect(ls.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY)).not.toBeNull();
  });

  test("local unlock stays unlocked when epoch storage event is adopted", async () => {
    const { ls } = sharedLocalStorage();
    const tabA = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabA);
    await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    expect(tabA.getUnlocked()).not.toBeNull();

    bumpVaultLockEpochForLocalRemount();
    handleVaultLockEpochStorageEvent();

    expect(tabA.getUnlocked()).not.toBeNull();
  });

  test("peer unlocked does not bump lock epoch while this tab stays locked", async () => {
    const { ls } = sharedLocalStorage();
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);
    await tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    tabB.lock();
    expect(tabB.getUnlocked()).toBeNull();

    const epochBefore = getVaultLockEpoch();
    applyVaultSessionSyncMessage(testVaultSessionSyncMessage("unlocked", "foreign-unlock-tab"));
    expect(getVaultLockEpoch()).toBe(epochBefore);
    expect(tabB.getUnlocked()).toBeNull();
  });

  test("peer lock applies once without ping-pong epoch writes", async () => {
    const { ls } = sharedLocalStorage();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);
    await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await tabB.unlock("pw");
    const epochAfterUnlock = Number(ls.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY));

    const lockMsg = testVaultSessionSyncMessage("lock", "foreign-tab-a");
    applyVaultSessionSyncMessage(lockMsg);
    expect(tabB.getUnlocked()).toBeNull();
    const epochAfterPeerLock = Number(ls.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY));

    applyVaultSessionSyncMessage(lockMsg);
    expect(Number(ls.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY))).toBe(epochAfterPeerLock);

    await tabA.unlock("pw");
    expect(tabA.getUnlocked()).not.toBeNull();
    expect(Number(ls.getItem(VAULT_LOCK_EPOCH_STORAGE_KEY))).toBeGreaterThan(epochAfterUnlock);
  });
});