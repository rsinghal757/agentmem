import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "./inbox-batch";

const PATH = "shared.md";

function buildSamePathCreateDeletePair(noteId: string, prefix: string) {
  const createId = `${prefix}-create`;
  const deleteId = `${prefix}-delete`;
  const create = createNoteRevision({
    noteId,
    revisionId: createId,
    path: PATH,
    markdown: `${noteId} body`,
    operation: "create",
    parentRevisionIds: [],
  });
  const del = createNoteRevision({
    noteId,
    revisionId: deleteId,
    path: PATH,
    markdown: create.markdown,
    operation: "delete",
    parentRevisionIds: [createId],
  });
  return [create, del] as const;
}

describe("IndexedDB same-path relay ingest", () => {
  test("A then B at one path converges in one pass; replay is duplicate-only", async () => {
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    const userId = `same-path-${randomUUID()}`;
    const noteA = `note-a-${randomUUID()}`;
    const noteB = `note-b-${randomUUID()}`;
    const [aCreate, aDelete] = buildSamePathCreateDeletePair(noteA, "rev-a");
    const [bCreate, bDelete] = buildSamePathCreateDeletePair(noteB, "rev-b");
    const batch = [aCreate, aDelete, bCreate, bDelete];

    let applyWrites = 0;
    const baseApply = storage.applySyncedRevision.bind(storage);
    storage.applySyncedRevision = async (uid, revision) => {
      const outcome = await baseApply(uid, revision);
      if (outcome === "applied") applyWrites += 1;
      return outcome;
    };

    const first = await ingestRevisionBatch(storage, userId, batch);
    expect(first.applied).toBe(4);
    expect(first.passes).toBeLessThanOrEqual(2);
    expect(applyWrites).toBe(4);

    const headA = await storage.getNoteHeadById(userId, noteA);
    const headB = await storage.getNoteHeadById(userId, noteB);
    expect(headA?.deleted).toBe(true);
    expect(headB?.deleted).toBe(true);
    expect(headA?.currentRevisionId).toBe(aDelete.revisionId);
    expect(headB?.currentRevisionId).toBe(bDelete.revisionId);

    applyWrites = 0;
    const second = await ingestRevisionBatch(storage, userId, batch);
    expect(second.applied).toBe(0);
    expect(second.passes).toBe(1);
    expect(second.duplicate).toBe(4);
    expect(applyWrites).toBe(0);
  });
});