import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRemoteRevision, payloadToNoteRevision } from "./inbox-ingest";

describe("ingestRemoteRevision applies remote ids verbatim", () => {
  test("create keeps remote noteId and revisionId", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u1";
    const remote = payloadToNoteRevision({
      noteId: "remote-note-uuid",
      revisionId: "remote-rev-uuid",
      parentRevisionIds: [],
      operation: "create",
      path: "synced.md",
      markdown: "from relay",
      timestamp: new Date().toISOString(),
    });
    const result = await ingestRemoteRevision(storage, userId, remote);
    expect(result).toBe("applied");
    const head = await storage.getNoteHead(userId, "synced.md");
    expect(head?.noteId).toBe("remote-note-uuid");
    expect(head?.currentRevisionId).toBe("remote-rev-uuid");
    const stored = await storage.getRevision(userId, "remote-rev-uuid");
    expect(stored?.noteId).toBe("remote-note-uuid");
  });

  test("update extends head when parents match", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u2";
    const create = createNoteRevision({
      noteId: "n",
      revisionId: "r1",
      path: "x.md",
      markdown: "v1",
      operation: "create",
      parentRevisionIds: [],
    });
    await storage.applySyncedRevision(userId, create);
    const update = payloadToNoteRevision({
      noteId: "n",
      revisionId: "r2",
      parentRevisionIds: ["r1"],
      operation: "update",
      path: "x.md",
      markdown: "v2",
      timestamp: new Date().toISOString(),
    });
    expect(await ingestRemoteRevision(storage, userId, update)).toBe("applied");
    const head = await storage.getNoteHead(userId, "x.md");
    expect(head?.currentRevisionId).toBe("r2");
  });
});