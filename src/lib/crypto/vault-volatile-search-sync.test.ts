import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  applyVaultMutationSyncMessage,
  resetVaultMutationSyncForTests,
} from "./vault-volatile-search-sync";

describe("volatile search cross-tab invalidation", () => {
  const userId = "volatile-sync-user";
  let session: VaultKeySession;

  beforeEach(() => {
    resetVaultMutationSyncForTests();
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
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
  });

  test("peer mutation clears volatile search docs and backfill marker", async () => {
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const tabA = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const tabB = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await tabA.prepareEncryptionAtRest(userId);

    await tabA.write(userId, "peer.md", "alpha-beta-gamma");
    await tabA.getSearchIndex().markSearchIndexBackfillComplete(userId);
    expect((await tabA.getSearchIndex().listForUser(userId)).length).toBe(1);

    await tabB.getSearchIndex().markSearchIndexBackfillComplete(userId);
    await tabB.write(userId, "local.md", "local-only");
    expect((await tabB.getSearchIndex().listForUser(userId)).length).toBe(1);

    applyVaultMutationSyncMessage({
      v: 1,
      id: "mut-1",
      tabId: "other-tab",
      userId,
      paths: ["peer.md"],
      at: Date.now(),
    });

    expect((await tabB.getSearchIndex().listForUser(userId)).map((d) => d.path)).toEqual([
      "local.md",
    ]);
    expect(await tabB.getSearchIndex().isSearchIndexBackfillComplete(userId)).toBe(false);
  });
});