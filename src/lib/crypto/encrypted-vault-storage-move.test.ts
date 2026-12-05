import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope, peekEnvelopeKeyId } from "./note-envelope";
import { VaultLockedError } from "./vault-session";

describe("EncryptedVaultStorage moveNote path AAD", () => {
  const userId = "move-user";
  let ls: {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
    removeItem: (k: string) => void;
  };
  let session: VaultKeySession;
  let inner: IndexedDbVaultStorage;
  let storage: EncryptedVaultStorage;

  beforeEach(async () => {
    const driver = new Map<string, string>();
    ls = {
      getItem: (k) => driver.get(k) ?? null,
      setItem: (k, v) => void driver.set(k, v),
      removeItem: (k) => void driver.delete(k),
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
    storage = new EncryptedVaultStorage(inner, {
      encryptionEnabled: () => session.isEncryptionEnabled(),
      getUnlockedSession: () => session.getUnlocked(),
    });
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
  });

  test("move re-wraps head ciphertext for destination path", async () => {
    await storage.write(userId, "notes/old.md", "binding-body");
    await storage.moveNote(userId, "notes/old.md", "notes/new.md");

    expect(await storage.read(userId, "notes/new.md")).toBe("binding-body");
    const raw = await inner.read(userId, "notes/new.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);

    await expect(storage.read(userId, "notes/old.md")).resolves.toBeNull();
  });

  test("move while locked throws before mutating storage", async () => {
    await storage.write(userId, "notes/old.md", "binding-body");
    session.lock();
    await expect(storage.moveNote(userId, "notes/old.md", "notes/new.md")).rejects.toBeInstanceOf(
      VaultLockedError,
    );
    await session.unlock("pw");
    expect(await storage.read(userId, "notes/old.md")).toBe("binding-body");
    expect(await inner.read(userId, "notes/new.md")).toBeNull();
  });

  test("move revision snapshot uses destination path AAD", async () => {
    await storage.write(userId, "a.md", "content");
    const head = await storage.moveNote(userId, "a.md", "b.md");
    expect(head.currentRevisionId).not.toBeNull();

    const moveRev = await inner.getRevision(userId, head.currentRevisionId!);
    expect(isEncryptedNoteEnvelope(moveRev!.markdown)).toBe(true);
    expect(peekEnvelopeKeyId(moveRev!.markdown)).toBe(session.getUnlocked()!.keyId);

    const revisions = await storage.listRevisions(userId, head.noteId);
    const latest = revisions.find((r) => r.revisionId === head.currentRevisionId);
    expect(latest?.markdown).toBe("content");
  });
});