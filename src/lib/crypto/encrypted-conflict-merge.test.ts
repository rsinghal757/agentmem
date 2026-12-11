import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "@/lib/nostr/sync/inbox-batch";
import { resolveBranchConflict } from "@/lib/vault/conflict-resolution";

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("encrypted conflict merge", () => {
  test("merge revision stored as envelope when vault is locked after write", async () => {
    const driver = memoryDriver();
    const session = new VaultKeySession(driver);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "merge-at-rest-passphrase",
      acknowledgedLockout: true,
    });
    const inner = new InMemoryVaultStorage();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const userId = "enc-merge-user";
    const create = createNoteRevision({
      noteId: "n1",
      revisionId: "r0",
      path: "n.md",
      markdown: "base",
      operation: "create",
      parentRevisionIds: [],
    });
    const branch = createNoteRevision({
      noteId: "n1",
      revisionId: "r-branch",
      path: "n.md",
      markdown: "branch",
      operation: "update",
      parentRevisionIds: ["r0"],
    });
    const linear = createNoteRevision({
      noteId: "n1",
      revisionId: "r-head",
      path: "n.md",
      markdown: "head",
      operation: "update",
      parentRevisionIds: ["r0"],
    });
    await ingestRevisionBatch(storage, userId, [create, linear, branch]);
    await resolveBranchConflict(storage, userId, {
      noteId: "n1",
      branchRevisionId: "r-branch",
      kind: "manual_merge",
      mergedMarkdown: "merged plaintext",
    });
    session.lock();
    const mergeHead = await storage.getNoteHeadById(userId, "n1");
    const raw = await inner.getRevision(userId, mergeHead!.currentRevisionId!);
    expect(isEncryptedNoteEnvelope(raw!.markdown)).toBe(true);
    await session.unlock("merge-at-rest-passphrase");
    expect(await storage.read(userId, "n.md")).toBe("merged plaintext");
  });
});