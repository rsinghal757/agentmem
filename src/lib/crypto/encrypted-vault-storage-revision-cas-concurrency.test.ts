import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
  resetEncryptedVaultRevisionCasHooksForTests,
  setBeforeEncryptedMoveCommitHookForTests,
  setBeforeEncryptedRestoreCommitHookForTests,
} from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { decryptNoteContent, encryptNoteContent } from "./note-envelope";
import type { RevisionCapableVaultStorage } from "@/types/vault";

type StorageBackend = {
  label: string;
  create: () => Promise<{
    inner: RevisionCapableVaultStorage & {
      read: (userId: string, path: string) => Promise<string | null>;
      patchNoteContentAtPath?: (
        userId: string,
        path: string,
        content: string,
      ) => Promise<void | "written" | "missing">;
    };
    clear: () => Promise<void>;
  }>;
};

const backends: StorageBackend[] = [
  {
    label: "IndexedDB",
    create: async () => {
      const inner = createTestIndexedDbVaultStorage(indexedDB);
      await inner.clear();
      return { inner, clear: async () => inner.clear() };
    },
  },
  {
    label: "InMemory",
    create: async () => {
      const inner = new InMemoryVaultStorage();
      inner.clear();
      return { inner, clear: async () => inner.clear() };
    },
  },
];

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

async function encryptedFixture(inner: RevisionCapableVaultStorage) {
  const session = new VaultKeySession(installLs());
  resetVaultKeySessionForTests(session);
  const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
  await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
  return { session, storage };
}

describe("encrypted move/restore revision CAS concurrency", () => {
  const userId = "rev-cas-race";

  beforeEach(() => {
    resetEncryptedVaultRevisionCasHooksForTests();
  });

  describe.each(backends)("$label", ({ create }) => {
    test("save during encrypted move keeps the newer body at destination", async () => {
      const { inner } = await create();
      const { storage, session } = await encryptedFixture(inner);
      await storage.write(userId, "src.md", "before-move");
      let patched = false;
      setBeforeEncryptedMoveCommitHookForTests(async () => {
        if (patched) return;
        patched = true;
        const unlocked = session.getUnlocked()!;
        const newer = await encryptNoteContent({
          vaultKey: unlocked.vaultKey,
          keyId: unlocked.keyId,
          userId,
          path: "src.md",
          plaintext: "saved-during-move",
        });
        if (typeof inner.patchNoteContentAtPath !== "function") {
          throw new Error("storage_missing_patch_hook");
        }
        await inner.patchNoteContentAtPath(userId, "src.md", newer);
      });
      await storage.moveNote(userId, "src.md", "dst.md");
      expect(await storage.read(userId, "dst.md")).toBe("saved-during-move");
      expect(await storage.read(userId, "src.md")).toBeNull();
    });

    test("move during encrypted restore re-seals for the live path", async () => {
      const { inner } = await create();
      const { storage, session } = await encryptedFixture(inner);
      await storage.write(userId, "live.md", "version-one");
      await storage.write(userId, "live.md", "version-two");
      const head = await storage.getNoteHead(userId, "live.md");
      const revisions = await storage.listRevisions(userId, head!.noteId);
      const restoreTarget = revisions.find((r) => r.markdown.includes("version-one"))!;

      let moved = false;
      setBeforeEncryptedRestoreCommitHookForTests(async () => {
        if (moved) return;
        moved = true;
        await storage.moveNote(userId, "live.md", "moved.md");
      });

      const restored = await storage.restoreRevision(userId, restoreTarget.revisionId);
      expect(restored.path).toBe("moved.md");
      expect(await storage.read(userId, "moved.md")).toContain("version-one");

      const unlocked = session.getUnlocked()!;
      const raw = await inner.read(userId, "moved.md");
      const plaintext = await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        expectedKeyId: unlocked.keyId,
        userId,
        path: "moved.md",
        envelope: raw!,
      });
      expect(plaintext).toContain("version-one");
    });
  });
});