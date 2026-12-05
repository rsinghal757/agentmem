import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "./inbox-batch";

describe("inbox move + batch ordering", () => {
  test("applies move by noteId and later update at destination", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    const noteId = "note-move";
    const create = createNoteRevision({
      noteId,
      revisionId: "r1",
      path: "old.md",
      markdown: "v1",
      operation: "create",
      parentRevisionIds: [],
    });
    const move = createNoteRevision({
      noteId,
      revisionId: "r2",
      path: "new.md",
      markdown: "v1",
      operation: "move",
      parentRevisionIds: ["r1"],
      meta: { fromPath: "old.md" },
    });
    const update = createNoteRevision({
      noteId,
      revisionId: "r3",
      path: "new.md",
      markdown: "v2",
      operation: "update",
      parentRevisionIds: ["r2"],
    });
    await ingestRevisionBatch(storage, userId, [update, move, create]);
    expect(await storage.exists(userId, "old.md")).toBe(false);
    expect(await storage.read(userId, "new.md")).toBe("v2");
    const head = await storage.getNoteHead(userId, "new.md");
    expect(head?.currentRevisionId).toBe("r3");
  });
});