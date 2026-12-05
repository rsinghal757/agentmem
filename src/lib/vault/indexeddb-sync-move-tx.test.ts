import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { createTestIndexedDbVaultStorage } from "./test-indexeddb-vault";
import { createNoteRevision } from "./note-revision-engine";

describe("IndexedDB applySyncedRevision move", () => {
  test("completes destination note when search index uses a separate transaction", async () => {
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    const userId = "idb-move-user";
    await storage.write(userId, "source.md", "payload");

    const head = await storage.getNoteHead(userId, "source.md");
    const move = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "move-remote",
      path: "dest.md",
      markdown: "payload",
      operation: "move",
      parentRevisionIds: [head!.currentRevisionId!],
      meta: { fromPath: "source.md" },
    });

    await storage.applySyncedRevision(userId, move);

    expect(await storage.read(userId, "dest.md")).toBe("payload");
    expect(await storage.exists(userId, "source.md")).toBe(false);
    const destHead = await storage.getNoteHead(userId, "dest.md");
    expect(destHead?.currentRevisionId).toBe("move-remote");
  });
});