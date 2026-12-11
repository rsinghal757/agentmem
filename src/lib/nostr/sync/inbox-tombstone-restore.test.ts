import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRemoteRevision, resolveHeadForIngest } from "./inbox-ingest";

describe("inbox tombstone parent matching", () => {
  test("resolveHeadForIngest returns deleted head for restoration", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    const noteId = "note-tomb";
    const create = createNoteRevision({
      noteId,
      revisionId: "r1",
      path: "x.md",
      markdown: "v1",
      operation: "create",
      parentRevisionIds: [],
    });
    const tombstone = createNoteRevision({
      noteId,
      revisionId: "r-del",
      path: "x.md",
      markdown: "v1",
      operation: "delete",
      parentRevisionIds: ["r1"],
    });
    await storage.applySyncedRevision(userId, create);
    await storage.applySyncedRevision(userId, tombstone);

    const head = await resolveHeadForIngest(storage, userId, tombstone);
    expect(head?.deleted).toBe(true);
    expect(head?.currentRevisionId).toBe("r-del");

    const restore = createNoteRevision({
      noteId,
      revisionId: "r-restore",
      path: "x.md",
      markdown: "v2",
      operation: "update",
      parentRevisionIds: ["r-del"],
    });
    expect(await ingestRemoteRevision(storage, userId, restore)).toBe("applied");
    expect(await storage.read(userId, "x.md")).toBe("v2");
  });
});