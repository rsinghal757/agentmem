import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { setDecryptKeyRingHookForTests } from "./note-envelope";
import { VaultKeySession, VaultLockedError, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "./note-envelope";

describe("encrypted vault crypto race guards", () => {
  const userId = "race-user";
  let session: VaultKeySession;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    setDecryptKeyRingHookForTests(null);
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
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.prepareEncryptionAtRest(userId);
  });

  afterEach(() => {
    setDecryptKeyRingHookForTests(null);
  });

  test.each([
    {
      label: "move",
      run: () => storage.moveNote(userId, "from.md", "to.md"),
      setup: async () => {
        await storage.write(userId, "from.md", "race-body");
      },
      assertIntact: async () => {
        expect(await inner.read(userId, "from.md")).not.toBeNull();
        expect(await inner.read(userId, "to.md")).toBeNull();
      },
    },
    {
      label: "restore",
      run: async () => {
        const head = await storage.getNoteHead(userId, "r.md");
        const revs = await storage.listRevisions(userId, head!.noteId);
        await storage.restoreRevision(userId, revs[0]!.revisionId);
      },
      setup: async () => {
        await storage.write(userId, "r.md", "v1-race");
        await storage.write(userId, "r.md", "v2-race");
      },
      assertIntact: async () => {
        const raw = await inner.read(userId, "r.md");
        expect(Boolean(raw && isEncryptedNoteEnvelope(raw))).toBe(true);
      },
    },
  ])("$label aborts without commit when peer lock follows decrypt", async ({ run, setup, assertIntact }) => {
    await setup();
    setDecryptKeyRingHookForTests(async (decrypt) => {
      const text = await decrypt();
      session.lockFromPeerTab();
      return text;
    });
    await expect(run()).rejects.toBeInstanceOf(VaultLockedError);
    setDecryptKeyRingHookForTests(null);
    await assertIntact();
  });
});