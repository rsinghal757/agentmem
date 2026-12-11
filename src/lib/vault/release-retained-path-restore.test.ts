import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { vaultSearch } from "./search";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { InMemoryVaultStorage } from "./memory-storage";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { VaultSearchIndex } from "./retrieval/types";

type VaultUnderTest = RevisionCapableVaultStorage & {
  getSearchIndex(): VaultSearchIndex;
};

async function assertRestoreRetainedPathDoesNotEvictOccupant(
  createStorage: () => VaultUnderTest,
): Promise<void> {
  const storage = createStorage();
  const userId = `retained-path-${randomUUID()}`;

  await storage.write(userId, "old.md", "A body");
  const aHead = await storage.getNoteHead(userId, "old.md");
  const createRevision = (await storage.listRevisions(userId, aHead!.noteId)).find(
    (row) => row.operation === "create",
  )!;

  await storage.moveNote(userId, "old.md", "new.md");
  await storage.delete(userId, "new.md");
  await storage.write(userId, "new.md", "B unique searchable token");
  const bHead = await storage.getNoteHead(userId, "new.md");
  expect(bHead?.noteId).not.toBe(aHead!.noteId);

  const searchIndex = storage.getSearchIndex();
  const beforeB = await vaultSearch(userId, "unique searchable", "fulltext", 10, storage, {
    embeddingsEnabled: false,
    index: searchIndex,
  });
  expect(beforeB.some((hit) => hit.path === "new.md")).toBe(true);

  await storage.restoreRevision(userId, createRevision.revisionId);

  expect(await storage.read(userId, "new.md")).toBe("B unique searchable token");
  expect(await storage.read(userId, "old.md")).toBe("A body");
  const afterB = await vaultSearch(userId, "unique searchable", "fulltext", 10, storage, {
    embeddingsEnabled: false,
    index: searchIndex,
  });
  expect(afterB.some((hit) => hit.path === "new.md")).toBe(true);
}

describe("releaseRetainedHeadAwayFromPath restore safety", () => {
  test("InMemory: unrelated occupant at tombstone path survives restore", async () => {
    await assertRestoreRetainedPathDoesNotEvictOccupant(() => new InMemoryVaultStorage());
  });

  test("IndexedDB: unrelated occupant at tombstone path survives restore", async () => {
    await assertRestoreRetainedPathDoesNotEvictOccupant(
      () => new IndexedDbVaultStorage(indexedDB, `idb-retained-${randomUUID()}`),
    );
  });
});