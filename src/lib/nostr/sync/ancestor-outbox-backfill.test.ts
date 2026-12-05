import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { enqueueMissingAncestorsForNote } from "./ancestor-outbox-backfill";
import { collectAncestorChain } from "./ancestor-outbox-backfill";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";

describe("ancestor outbox backfill", () => {
  test("enqueues create before update in parent-first order", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    const outbox = createTestSyncOutboxStorage(indexedDB, `ancestor-${randomUUID()}`);
    await storage.write(userId, "chain.md", "v1");
    await storage.write(userId, "chain.md", "v2");
    const head = await storage.getNoteHead(userId, "chain.md");
    const enqueued = await enqueueMissingAncestorsForNote({
      userId,
      noteId: head!.noteId,
      storage,
      outbox,
      vaultId: "vault-test",
      relayUrls: ["ws://localhost:7777"],
    });
    expect(enqueued).toBeGreaterThanOrEqual(2);
    const revisions = await storage.listRevisions(userId, head!.noteId);
    const chainIds = collectAncestorChain(revisions, head!.currentRevisionId!).map(
      (rev) => rev.revisionId,
    );
    const entryIds = new Set(
      (await outbox.listAllEntriesForUser(userId)).map((entry) => entry.revisionId),
    );
    for (const revisionId of chainIds) {
      expect(entryIds.has(revisionId)).toBe(true);
    }
    const createRev = revisions.find((r) => r.operation === "create")!;
    const updateRev = revisions.find((r) => r.operation === "update")!;
    expect(chainIds.indexOf(createRev.revisionId)).toBeLessThan(chainIds.indexOf(updateRev.revisionId));
    const again = await enqueueMissingAncestorsForNote({
      userId,
      noteId: head!.noteId,
      storage,
      outbox,
      vaultId: "vault-test",
      relayUrls: ["ws://localhost:7777"],
    });
    expect(again).toBe(0);
  });
});