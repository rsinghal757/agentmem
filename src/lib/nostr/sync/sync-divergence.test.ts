import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { ingestRevisionBatch } from "./inbox-batch";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { summarizeSyncDivergence } from "./sync-divergence";

describe("summarizeSyncDivergence", () => {
  test("counts revisions off the applied head ancestry", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "div-user";
    const create = createNoteRevision({
      noteId: "note-1",
      revisionId: "rev-create",
      path: "x.md",
      markdown: "base",
      operation: "create",
      parentRevisionIds: [],
    });
    const linear = createNoteRevision({
      noteId: "note-1",
      revisionId: "rev-linear",
      path: "x.md",
      markdown: "linear",
      operation: "update",
      parentRevisionIds: ["rev-create"],
    });
    const branch = createNoteRevision({
      noteId: "note-1",
      revisionId: "rev-branch",
      path: "x.md",
      markdown: "branch",
      operation: "update",
      parentRevisionIds: ["rev-create"],
    });
    await ingestRevisionBatch(storage, userId, [create, linear, branch]);
    const summary = await summarizeSyncDivergence(storage, userId);
    expect(summary.archivedBranchCount).toBeGreaterThan(0);
    expect(summary.affectedNoteIds).toContain("note-1");
  });
});