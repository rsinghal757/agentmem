import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { createTestIndexedDbVaultStorage } from "./test-indexeddb-vault";
import { createNoteRevision } from "./note-revision-engine";
import { VaultSyncPathCollisionError } from "./errors";

describe("IndexedDB synced move transaction abort", () => {
  test("collision before destination put leaves source note intact", async () => {
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    const userId = "abort-user";
    await storage.write(userId, "blocker.md", "blocked");
    await storage.write(userId, "source.md", "moving");

    const sourceHead = await storage.getNoteHead(userId, "source.md");
    const blocker = await storage.getNoteHead(userId, "blocker.md");
    const move = createNoteRevision({
      noteId: sourceHead!.noteId,
      revisionId: "bad-move",
      path: "blocker.md",
      markdown: "moving",
      operation: "move",
      parentRevisionIds: [sourceHead!.currentRevisionId!],
      meta: { fromPath: "source.md" },
    });

    await expect(storage.applySyncedRevision(userId, move)).rejects.toBeInstanceOf(
      VaultSyncPathCollisionError,
    );
    expect(await storage.read(userId, "source.md")).toBe("moving");
    expect(await storage.read(userId, "blocker.md")).toBe("blocked");
    expect(blocker?.noteId).not.toBe(sourceHead?.noteId);
  });
});