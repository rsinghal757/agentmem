import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { InMemoryVaultStorage } from "./memory-storage";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { createNoteRevision } from "./note-revision-engine";
import { ingestRemoteRevision } from "@/lib/nostr/sync/inbox-ingest";

const userId = "cas-user";

describe("sync apply parent CAS", () => {
  test("InMemory: local advance wins; stale remote revision archived", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "note.md", "v1");
    const head = await storage.getNoteHead(userId, "note.md");
    const staleRemote = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "remote-stale",
      path: "note.md",
      markdown: "remote",
      operation: "update",
      parentRevisionIds: [head!.currentRevisionId!],
    });
    await storage.write(userId, "note.md", "v2-local");
    const outcome = await storage.applySyncedRevision(userId, staleRemote);
    expect(outcome).toBe("conflict");
    expect(await storage.read(userId, "note.md")).toBe("v2-local");
    expect((await storage.getRevision(userId, "remote-stale"))?.markdown).toBe("remote");
  });

  test("IndexedDB: ingest archives remote when head moved locally", async () => {
    const storage = new IndexedDbVaultStorage(indexedDB, `idb-cas-${randomUUID()}`);
    await storage.write(userId, "note.md", "v1");
    const head = await storage.getNoteHead(userId, "note.md");
    const remote = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "remote-stale-idb",
      path: "note.md",
      markdown: "remote-idb",
      operation: "update",
      parentRevisionIds: [head!.currentRevisionId!],
    });
    await storage.write(userId, "note.md", "local-wins");
    const ingest = await ingestRemoteRevision(storage, userId, remote);
    expect(ingest).toBe("stored");
    expect(await storage.read(userId, "note.md")).toBe("local-wins");
  });
});