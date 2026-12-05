import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  applyVaultMutationSyncMessage,
  resetVaultMutationSyncForTests,
} from "./vault-volatile-search-sync";
import { testVaultSessionSyncMessage } from "./vault-session-sync-helpers";
import { applyVaultSessionSyncMessage } from "./vault-session-sync";

const userId = "cache-matrix-user";

function installLs() {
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

describe("per-tab cache invalidation matrix", () => {
  beforeEach(() => {
    resetVaultMutationSyncForTests();
    installLs();
  });

  test.each([
  {
    label: "write",
    mutate: async (s: EncryptedVaultStorage) => s.write(userId, "c.md", "tok"),
    paths: ["c.md"],
  },
  {
    label: "delete",
    mutate: async (s: EncryptedVaultStorage) => {
      await s.write(userId, "c.md", "tok");
      await s.delete(userId, "c.md");
    },
    paths: ["c.md"],
  },
  {
    label: "move",
    mutate: async (s: EncryptedVaultStorage) => {
      await s.write(userId, "from.md", "tok");
      await s.moveNote(userId, "from.md", "to.md");
    },
    paths: ["from.md", "to.md"],
  },
  {
    label: "restore",
    mutate: async (s: EncryptedVaultStorage) => {
      await s.write(userId, "r.md", "v1");
      await s.write(userId, "r.md", "v2");
      const head = await s.getNoteHead(userId, "r.md");
      const revs = await s.listRevisions(userId, head!.noteId);
      await s.restoreRevision(userId, revs[0]!.revisionId);
    },
    paths: ["r.md"],
  },
])("peer $label clears stale volatile search on other tab", async ({ mutate, paths }) => {
    const session = new VaultKeySession(globalThis.localStorage as never);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const origin = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const peer = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await origin.prepareEncryptionAtRest(userId);
    await peer.getSearchIndex().markSearchIndexBackfillComplete(userId);

    await mutate(origin);

    applyVaultMutationSyncMessage({
      v: 1,
      id: `peer-${paths.join("-")}-${Date.now()}`,
      tabId: "foreign-tab",
      userId,
      paths: [...paths],
      at: Date.now(),
    });

    expect(await peer.getSearchIndex().isSearchIndexBackfillComplete(userId)).toBe(false);
    for (const path of paths) {
      expect(await peer.getSearchIndex().getDocument(userId, path)).toBeNull();
    }
  });

  test("peer lock clears unlock-derived volatile search visibility", async () => {
    const session = new VaultKeySession(globalThis.localStorage as never);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(userId, "n.md", "visible");
    expect((await storage.getSearchIndex().listForUser(userId)).length).toBe(1);

    applyVaultSessionSyncMessage(testVaultSessionSyncMessage("lock", "foreign"));
    expect((await storage.getSearchIndex().listForUser(userId)).length).toBe(0);
  });
});