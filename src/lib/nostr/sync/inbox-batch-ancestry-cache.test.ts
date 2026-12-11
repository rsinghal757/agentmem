import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "./inbox-batch";

describe("ingest batch ancestry cache", () => {
  test("loads listRevisions once per note while classifying stale duplicates", async () => {
    const inner = new InMemoryVaultStorage();
    let listRevisionCalls = 0;
    const storage: InMemoryVaultStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "listRevisions") {
          return async (userId: string, noteId: string) => {
            listRevisionCalls += 1;
            return target.listRevisions(userId, noteId);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as InMemoryVaultStorage;

    const userId = "ancestry-cache";
    await storage.write(userId, "chain.md", "v1");
    await storage.write(userId, "chain.md", "v2");
    await storage.write(userId, "chain.md", "v3");
    const head = await storage.getNoteHead(userId, "chain.md");
    const history = await storage.listRevisions(userId, head!.noteId);
    const stale = history.filter((row) => row.revisionId !== head!.currentRevisionId);

    const batch = stale.map((row) =>
      createNoteRevision({
        noteId: row.noteId,
        revisionId: row.revisionId,
        path: row.path,
        markdown: row.markdown,
        operation: row.operation,
        parentRevisionIds: [...row.parentRevisionIds],
        timestamp: row.timestamp,
      }),
    );

    listRevisionCalls = 0;
    const result = await ingestRevisionBatch(storage, userId, batch);
    expect(result.duplicate).toBe(batch.length);
    expect(result.applied).toBe(0);
    expect(listRevisionCalls).toBe(1);
  });
});