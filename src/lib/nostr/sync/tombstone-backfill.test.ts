import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { backfillRelayOutboxAncestors } from "./ancestor-outbox-backfill";
import { ingestRevisionBatch } from "./inbox-batch";

const userId = "tombstone-backfill-user";
const relay = "ws://relay-tomb";

describe("tombstone relay backfill", () => {
  test("deleted note with revision-only history is enqueued for relay backfill", async () => {
    const storage = new InMemoryVaultStorage();
    const outbox = createTestSyncOutboxStorage(indexedDB, `tomb-outbox-${randomUUID()}`);
    await storage.write(userId, "gone.md", "body");
    const head = await storage.getNoteHead(userId, "gone.md");
    await storage.delete(userId, "gone.md");
    expect((await storage.listNoteHeads(userId)).length).toBe(0);
    expect(await storage.listRevisions(userId, head!.noteId)).not.toHaveLength(0);

    const enqueued = await backfillRelayOutboxAncestors({
      userId,
      storage,
      outbox,
      vaultId: "vault-tomb",
      relayUrls: [relay],
    });
    expect(enqueued).toBeGreaterThan(0);
    const deleteRev = (await storage.listRevisions(userId, head!.noteId)).find(
      (r) => r.operation === "delete",
    );
    expect(deleteRev).toBeDefined();
    const row = await outbox.getEntry(userId, deleteRev!.revisionId);
    expect(row?.relayAcks[relay]).toBe("pending");
  });

  test("empty vault converges after ingesting tombstone chain", async () => {
    const source = new InMemoryVaultStorage();
    await source.write(userId, "synced.md", "text");
    const head = await source.getNoteHead(userId, "synced.md");
    await source.delete(userId, "synced.md");
    const revisions = await source.listRevisions(userId, head!.noteId);

    const empty = new InMemoryVaultStorage();
    const counts = await ingestRevisionBatch(empty, userId, revisions);
    expect(counts.applied).toBeGreaterThan(0);
    expect(await empty.read(userId, "synced.md")).toBeNull();
    const tombHead = await empty.getNoteHeadById(userId, head!.noteId);
    expect(tombHead?.deleted).toBe(true);
  });
});