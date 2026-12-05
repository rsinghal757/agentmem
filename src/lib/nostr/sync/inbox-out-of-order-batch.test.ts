import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRemoteRevision } from "./inbox-ingest";
import { ingestRevisionBatch } from "./inbox-batch";

const userId = "out-of-order-user";
const noteId = "note-out-of-order";

function buildCreateUpdateRevisions() {
  const create = createNoteRevision({
    noteId,
    revisionId: "rev-create",
    path: "note.md",
    markdown: "create body",
    operation: "create",
    parentRevisionIds: [],
  });
  const update = createNoteRevision({
    noteId,
    revisionId: "rev-update",
    path: "note.md",
    markdown: "update body",
    operation: "update",
    parentRevisionIds: [create.revisionId],
  });
  return { create, update };
}

async function assertTwoBatchConvergence(
  storage: Parameters<typeof ingestRemoteRevision>[0],
): Promise<void> {
  const { create, update } = buildCreateUpdateRevisions();
  expect(await ingestRemoteRevision(storage, userId, update)).toBe("stored");
  const counts = await ingestRevisionBatch(storage, userId, [create, update]);
  expect(counts.applied).toBeGreaterThanOrEqual(2);
  expect(await storage.read(userId, "note.md")).toBe("update body");
}

describe("inbox out-of-order two-batch convergence", () => {
  test("InMemory: update first then create+update lands on update body", async () => {
    await assertTwoBatchConvergence(new InMemoryVaultStorage());
  });

  test("IndexedDB: update first then create+update lands on update body", async () => {
    const storage = new IndexedDbVaultStorage(indexedDB, `idb-ofo-${randomUUID()}`);
    await assertTwoBatchConvergence(storage);
  });
});