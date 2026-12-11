import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRemoteRevision, payloadToNoteRevision } from "./inbox-ingest";

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("inbox path collision", () => {
  test("archives remote create when destination path is another live note", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    await storage.write(userId, "shared.md", "local content");
    const localHead = await storage.getNoteHead(userId, "shared.md");

    const remoteCreate = payloadToNoteRevision({
      noteId: "remote-note-id",
      revisionId: "remote-create",
      parentRevisionIds: [],
      operation: "create",
      path: "shared.md",
      markdown: "remote",
      timestamp: new Date().toISOString(),
    });

    expect(await ingestRemoteRevision(storage, userId, remoteCreate)).toBe("stored");
    expect(await storage.read(userId, "shared.md")).toBe("local content");
    expect(localHead?.noteId).not.toBe("remote-note-id");
    const orphan = await storage.getRevision(userId, "remote-create");
    expect(orphan).not.toBeNull();
  });

  test("archives remote move destination collision without touching local note", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    await storage.write(userId, "blocked.md", "blocker");
    await storage.write(userId, "source.md", "mover");
    const sourceHead = await storage.getNoteHead(userId, "source.md");

    const move = createNoteRevision({
      noteId: sourceHead!.noteId,
      revisionId: "remote-move",
      path: "blocked.md",
      markdown: "mover",
      operation: "move",
      parentRevisionIds: [sourceHead!.currentRevisionId!],
      meta: { fromPath: "source.md" },
    });
    expect(await ingestRemoteRevision(storage, userId, move)).toBe("stored");
    expect(await storage.read(userId, "blocked.md")).toBe("blocker");
    expect(await storage.read(userId, "source.md")).toBe("mover");
  });

  test("encrypted vault stores collision orphan as envelope", async () => {
    const driver = memoryDriver();
    const session = new VaultKeySession(driver);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "collision-passphrase-test", acknowledgedLockout: true });
    const inner = new InMemoryVaultStorage();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const userId = "u";
    await storage.write(userId, "occupied.md", "local");
    const remote = payloadToNoteRevision({
      noteId: "other",
      revisionId: "coll-rev",
      parentRevisionIds: [],
      operation: "create",
      path: "occupied.md",
      markdown: "remote",
      timestamp: new Date().toISOString(),
    });
    expect(await ingestRemoteRevision(storage, userId, remote)).toBe("stored");
    const raw = await inner.getRevision(userId, "coll-rev");
    expect(isEncryptedNoteEnvelope(raw!.markdown)).toBe(true);
    expect(await storage.read(userId, "occupied.md")).toBe("local");
  });
});