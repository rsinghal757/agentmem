import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("encrypted inbound tombstones and orphans", () => {
  test("applySyncedRevision and storeOrphanRevision persist envelopes", async () => {
    const driver = memoryDriver();
    const session = new VaultKeySession(driver);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "tombstone-test-passphrase", acknowledgedLockout: true });
    const inner = new InMemoryVaultStorage();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const userId = "u";
    await storage.write(userId, "x.md", "secret plaintext");
    const head = await storage.getNoteHead(userId, "x.md");
    const tombstone = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "del-rev",
      path: "x.md",
      markdown: "secret plaintext",
      operation: "delete",
      parentRevisionIds: [head!.currentRevisionId!],
    });
    await storage.applySyncedRevision(userId, tombstone);
    const sealedTombstone = await inner.getRevision(userId, "del-rev");
    expect(sealedTombstone).not.toBeNull();
    expect(isEncryptedNoteEnvelope(sealedTombstone!.markdown)).toBe(true);
    expect(sealedTombstone!.markdown.includes("secret plaintext")).toBe(false);

    const orphan = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "orphan-rev",
      path: "x.md",
      markdown: "branch",
      operation: "update",
      parentRevisionIds: ["missing-parent"],
    });
    await storage.storeOrphanRevision(userId, orphan);
    const sealedOrphan = await inner.getRevision(userId, "orphan-rev");
    expect(isEncryptedNoteEnvelope(sealedOrphan!.markdown)).toBe(true);
  });
});