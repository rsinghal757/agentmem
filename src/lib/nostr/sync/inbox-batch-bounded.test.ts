import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "./inbox-batch";

function buildLinearChain(count: number) {
  const noteId = "note-chain";
  const revisions = [];
  let parentIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const revisionId = `r-${index}`;
    const operation = index === 0 ? "create" : "update";
    revisions.push(
      createNoteRevision({
        noteId,
        revisionId,
        path: "chain.md",
        markdown: `v${index}`,
        operation,
        parentRevisionIds: [...parentIds],
      }),
    );
    parentIds = [revisionId];
  }
  return revisions;
}

describe("ingestRevisionBatch bounded passes", () => {
  test("converges with passes bounded by chain length and skips re-archiving", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    const chain = buildLinearChain(12);
    const shuffled = [...chain].sort((a, b) => b.revisionId.localeCompare(a.revisionId));

    let orphanWrites = 0;
    const baseStore = storage.storeOrphanRevision.bind(storage);
    storage.storeOrphanRevision = async (uid, revision) => {
      orphanWrites += 1;
      return baseStore(uid, revision);
    };

    const first = await ingestRevisionBatch(storage, userId, shuffled);
    expect(first.applied).toBe(chain.length);
    expect(first.passes).toBeLessThanOrEqual(chain.length);
    expect(orphanWrites).toBeLessThanOrEqual(chain.length);

    orphanWrites = 0;
    const second = await ingestRevisionBatch(storage, userId, chain);
    expect(second.applied).toBe(0);
    expect(second.passes).toBe(1);
    expect(orphanWrites).toBe(0);
    expect(second.duplicate).toBeGreaterThanOrEqual(chain.length);
  });
});