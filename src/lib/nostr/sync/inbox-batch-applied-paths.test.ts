import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "./inbox-batch";

describe("ingestRevisionBatch appliedPaths", () => {
  test("lists paths for applied revisions including move source", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    await storage.write(userId, "old.md", "body");
    const head = await storage.getNoteHead(userId, "old.md");

    const moveRev = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "rev-move",
      path: "new.md",
      markdown: "body",
      operation: "move",
      parentRevisionIds: [head!.currentRevisionId!],
      timestamp: Date.now(),
      meta: { fromPath: "old.md" },
    });

    const batch = await ingestRevisionBatch(storage, userId, [moveRev]);
    expect(batch.applied).toBe(1);
    expect(batch.appliedPaths).toContain("new.md");
    expect(batch.appliedPaths).toContain("old.md");
  });
});