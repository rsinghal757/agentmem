import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
  setBeforeInitialWrappedKeyCommitHookForTests,
} from "./vault-session";
import { readWrappedVaultKey } from "./vault-key-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";

function sharedLs() {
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
  return ls;
}

describe("vault enable encryption setup races", () => {
  const userId = "enable-race-user";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    setBeforeInitialWrappedKeyCommitHookForTests(null);
  });

  test("concurrent setup persists exactly one wrapped key and both tabs can decrypt", async () => {
    const ls = sharedLs();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);

    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storageA = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tabA));
    const storageB = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tabB));

    let releaseB!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseB = resolve;
    });

    setBeforeInitialWrappedKeyCommitHookForTests(async () => {
      await gate;
    });

    const enableA = tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const enableB = tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });

    releaseB();
    await Promise.all([enableA, enableB]);

    const record = readWrappedVaultKey(ls);
    expect(record).not.toBeNull();
    expect(tabA.getUnlocked()).not.toBeNull();
    expect(tabB.getUnlocked()).not.toBeNull();
    expect(tabA.requireUnlocked().keyId).toBe(record!.keyId);
    expect(tabB.requireUnlocked().keyId).toBe(record!.keyId);

    await storageA.write(userId, "note.md", "winner-body");
    expect(await storageB.read(userId, "note.md")).toBe("winner-body");
  });

  test("second setup adopts persisted key instead of overwriting wrap", async () => {
    const ls = sharedLs();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);

    await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const winnerKeyId = readWrappedVaultKey(ls)!.keyId;
    await tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });

    expect(readWrappedVaultKey(ls)!.keyId).toBe(winnerKeyId);
    expect(tabB.requireUnlocked().keyId).toBe(winnerKeyId);
  });
});