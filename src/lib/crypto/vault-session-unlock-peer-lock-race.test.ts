import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  VaultKeySession,
  VaultLockedError,
  resetVaultKeySessionForTests,
  setAfterUnwrapBeforeUnlockInstallHookForTests,
} from "./vault-session";

function sharedLs() {
  const driver = new Map<string, string>();
  const ls = {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
  return ls;
}

describe("unlock vs peer lock race", () => {
  beforeEach(() => {
    setAfterUnwrapBeforeUnlockInstallHookForTests(null);
  });

  afterEach(() => {
    setAfterUnwrapBeforeUnlockInstallHookForTests(null);
  });

  test("peer lock during unlock prevents installing session", async () => {
    const ls = sharedLs();
    const tab = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tab);
    await tab.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    tab.lock();

    setAfterUnwrapBeforeUnlockInstallHookForTests(() => {
      tab.lockFromPeerTab();
    });

    await expect(tab.unlock("pw")).rejects.toBeInstanceOf(VaultLockedError);
    expect(tab.getUnlocked()).toBeNull();
  });

  test("local lock during unlock prevents installing session", async () => {
    const ls = sharedLs();
    const tab = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tab);
    await tab.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    tab.lock();

    setAfterUnwrapBeforeUnlockInstallHookForTests(() => {
      tab.lock();
    });

    await expect(tab.unlock("pw")).rejects.toBeInstanceOf(VaultLockedError);
    expect(tab.getUnlocked()).toBeNull();
  });
});