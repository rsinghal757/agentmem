import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import {
  VaultKeySession,
  VaultLockedError,
  resetVaultKeySessionForTests,
  setAfterUnwrapBeforeUnlockInstallHookForTests,
  setBeforeAdoptUnlockedSessionHookForTests,
  setBeforeInitialWrappedKeyCommitHookForTests,
} from "./vault-session";
import { readWrappedVaultKey } from "./vault-key-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";
import { resetVaultSessionSyncForTests } from "./vault-session-sync";

type TabSession = VaultKeySession;

function makeTabs() {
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
  const tabA = new VaultKeySession(ls);
  const tabB = new VaultKeySession(ls);
  return { ls, tabA, tabB };
}

describe("vault session transition race matrix", () => {
  const userId = "session-matrix-user";

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultSessionSyncForTests();
    setBeforeInitialWrappedKeyCommitHookForTests(null);
    setAfterUnwrapBeforeUnlockInstallHookForTests(null);
    setBeforeAdoptUnlockedSessionHookForTests(null);
  });

  async function storageFor(tab: TabSession) {
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    return new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tab));
  }

  test.each([
    {
      label: "peer lock during unlock",
      inject: (tabA: TabSession) => {
        setAfterUnwrapBeforeUnlockInstallHookForTests(() => {
          tabA.lockFromPeerTab();
        });
      },
      runPrimary: async (tabA: TabSession) => {
        await tabA.unlock("pw");
      },
      expectUnlocked: false,
    },
    {
      label: "peer lock before install during first setup",
      fresh: true,
      inject: (tabA: TabSession) => {
        setBeforeAdoptUnlockedSessionHookForTests(() => {
          tabA.lockFromPeerTab();
        });
      },
      runPrimary: async (tabA: TabSession) => {
        await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
      },
      expectUnlocked: false,
    },
  ])(
    "$label aborts stale install",
    async ({ inject, runPrimary, expectUnlocked, fresh }) => {
      const { tabA, tabB } = makeTabs();
      resetVaultKeySessionForTests(tabB);
      if (!fresh) {
        await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
        tabA.lock();
      }
      inject(tabA);
      if (expectUnlocked) {
        await runPrimary(tabA);
        expect(tabA.getUnlocked()).not.toBeNull();
      } else {
        await expect(runPrimary(tabA)).rejects.toBeInstanceOf(VaultLockedError);
        expect(tabA.getUnlocked()).toBeNull();
      }
    },
  );

  test("setup vs setup retains single wrapped key", async () => {
    const { ls, tabA, tabB } = makeTabs();
    resetVaultKeySessionForTests(tabB);

    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storageA = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tabA));
    const storageB = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(tabB));

    await Promise.all([
      tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true }),
      tabB.enableEncryption({ passphrase: "pw", acknowledgedLockout: true }),
    ]);

    const record = readWrappedVaultKey(ls);
    expect(record).not.toBeNull();
    await storageA.write(userId, "x.md", "plain");
    expect(await storageB.read(userId, "x.md")).toBe("plain");
  });
});