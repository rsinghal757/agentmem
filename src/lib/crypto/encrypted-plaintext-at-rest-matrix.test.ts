import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { dumpPersistedSearchIndexJson } from "./encrypted-vault-search";
import { VaultKeySession, VaultLockedError, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";

const userId = "at-rest-matrix-user";
const SECRET = "at-rest-matrix-secret-token";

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

async function assertNoPlaintextAtRest(inner: IndexedDbVaultStorage, paths: readonly string[]) {
  const dump = await dumpPersistedSearchIndexJson(inner, userId);
  expect(dump).not.toContain(SECRET);
  for (const path of paths) {
    const raw = await inner.read(userId, path);
    if (!raw) continue;
    expect(isEncryptedNoteEnvelope(raw)).toBe(true);
    expect(raw).not.toContain(SECRET);
  }
  const revisions = await inner.listAllRevisionsForUser?.(userId);
  if (revisions) {
    for (const revision of revisions) {
      if (!revision.markdown) continue;
      expect(revision.markdown).not.toContain(SECRET);
    }
  }
}

describe("encrypted vault no plaintext at rest", () => {
  beforeEach(() => {
    installLs();
  });

  test.each([
    {
      label: "write",
      run: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "n.md", `---\ntitle: T\n---\n${SECRET}`);
      },
      paths: ["n.md"],
    },
    {
      label: "append-edit",
      run: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "n.md", `body\n${SECRET}`);
        await storage.write(userId, "n.md", `body\n${SECRET}\nmore`);
      },
      paths: ["n.md"],
    },
    {
      label: "move",
      run: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "from.md", SECRET);
        await storage.moveNote(userId, "from.md", "to.md");
      },
      paths: ["to.md"],
    },
    {
      label: "restore",
      run: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "r.md", `v1-${SECRET}`);
        await storage.write(userId, "r.md", `v2-${SECRET}`);
        const head = await storage.getNoteHead(userId, "r.md");
        const revisions = await storage.listRevisions(userId, head!.noteId);
        await storage.restoreRevision(userId, revisions[0]!.revisionId);
      },
      paths: ["r.md"],
    },
    {
      label: "delete",
      run: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "d.md", SECRET);
        await storage.delete(userId, "d.md");
      },
      paths: [],
    },
    {
      label: "hosted-import",
      run: async (storage: EncryptedVaultStorage) => {
        const { importHostedVaultIntoLocal } = await import(
          "@/lib/vault/client/import-from-hosted"
        );
        await importHostedVaultIntoLocal(userId, storage, {
          listMarkdownPaths: async () => ["imported.md"],
          readContent: async () => `---\ntitle: I\n---\n${SECRET}`,
        });
      },
      paths: ["imported.md"],
    },
    {
      label: "rotate-reencrypt",
      run: async (storage: EncryptedVaultStorage, session: VaultKeySession) => {
        await storage.write(userId, "m.md", SECRET);
        const rot = await session.rotateVaultKey({
          currentPassphrase: "pw",
          newPassphrase: "pw2",
          acknowledgedLockout: true,
        });
        await reencryptAllEnvelopesForNewKey({
          storage,
          userId,
          paths: ["m.md"],
          oldVaultKey: rot.previousVaultKey,
          oldKeyId: rot.previousKeyId,
          newSession: rot.newSession,
        });
        rot.previousVaultKey.fill(0);
      },
      paths: ["m.md"],
    },
  ])("after $label + lock, IDB has no searchable plaintext", async ({ run, paths }) => {
    const ls = installLs();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.prepareEncryptionAtRest(userId);
    await run(storage, session);
    session.lock();
    await assertNoPlaintextAtRest(inner, paths);
  });

  test.each([
    {
      label: "move",
      run: (storage: EncryptedVaultStorage) =>
        storage.moveNote(userId, "from.md", "to.md"),
      setup: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "from.md", SECRET);
      },
    },
    {
      label: "restore",
      run: async (storage: EncryptedVaultStorage) => {
        const head = await storage.getNoteHead(userId, "r.md");
        const revs = await storage.listRevisions(userId, head!.noteId);
        await storage.restoreRevision(userId, revs[0]!.revisionId);
      },
      setup: async (storage: EncryptedVaultStorage) => {
        await storage.write(userId, "r.md", "v1");
        await storage.write(userId, "r.md", "v2");
      },
    },
    {
      label: "write",
      run: (storage: EncryptedVaultStorage) => storage.write(userId, "n.md", SECRET),
    },
  ])("$label rejects when locked before mutating", async ({ run, setup }) => {
    const ls = installLs();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    if (setup) {
      await setup(storage);
    }
    session.lock();
    await expect(run(storage)).rejects.toBeInstanceOf(VaultLockedError);
  });
});