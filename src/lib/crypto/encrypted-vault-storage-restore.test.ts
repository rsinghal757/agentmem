import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { dumpPersistedSearchIndexJson } from "./encrypted-vault-search";
import { VaultKeySession, VaultLockedError, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import { testVaultSessionSyncMessage } from "./vault-session-sync-helpers";
import { applyVaultSessionSyncMessage } from "./vault-session-sync";

const userId = "restore-atomic-user";
const SECRET = "restore-secret-corpus-token";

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

describe("EncryptedVaultStorage restoreRevision", () => {
  let session: VaultKeySession;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    const ls = installLs();
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.prepareEncryptionAtRest(userId);
  });

  test("commits only ciphertext in one restore transaction", async () => {
    await storage.write(userId, "note.md", `---\ntitle: R\n---\n${SECRET}-v1`);
    await storage.write(userId, "note.md", `---\ntitle: R\n---\n${SECRET}-v2`);
    const head = await storage.getNoteHead(userId, "note.md");
    const revisions = await storage.listRevisions(userId, head!.noteId);
    const targetRevision = revisions.find((r) => r.markdown.includes("v1"))!;

    const restored = await storage.restoreRevision(userId, targetRevision.revisionId);

    const rawNote = await inner.read(userId, restored.path);
    expect(isEncryptedNoteEnvelope(rawNote!)).toBe(true);
    expect(rawNote).not.toContain(SECRET);

    const rawRev = await inner.getRevision(userId, restored.currentRevisionId!);
    expect(isEncryptedNoteEnvelope(rawRev!.markdown)).toBe(true);
    expect(rawRev!.markdown).not.toContain(SECRET);

    const dump = await dumpPersistedSearchIndexJson(inner, userId);
    expect(dump).not.toContain(SECRET);

    expect(await storage.read(userId, restored.path)).toContain(`${SECRET}-v1`);
  });

  test("rejects restore when session locked", async () => {
    await storage.write(userId, "note.md", SECRET);
    await storage.write(userId, "note.md", `${SECRET}-updated`);
    const head = await storage.getNoteHead(userId, "note.md");
    const revisions = await storage.listRevisions(userId, head!.noteId);
    session.lock();
    await expect(storage.restoreRevision(userId, revisions[0]!.revisionId)).rejects.toBeInstanceOf(
      VaultLockedError,
    );
  });
});

describe("offline vault unlock gate", () => {
  test("peer-tab lock clears session unlocked state used by shell hook", async () => {
    installLs();
    const session = new VaultKeySession(globalThis.localStorage as never);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await session.unlock("pw");
    expect(session.isUnlocked()).toBe(true);

    applyVaultSessionSyncMessage(testVaultSessionSyncMessage("lock", "foreign-peer"));
    expect(session.isUnlocked()).toBe(false);
    expect(session.isEncryptionEnabled() && !session.isUnlocked()).toBe(true);
  });
});