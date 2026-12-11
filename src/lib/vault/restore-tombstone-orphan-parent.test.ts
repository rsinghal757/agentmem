import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { ingestRevisionBatch } from "@/lib/nostr/sync/inbox-batch";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { InMemoryVaultStorage } from "./memory-storage";
import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";

type VaultUnderTest = RevisionCapableVaultStorage & {
  restoreRevisionSnapshotCas?: (
    userId: string,
    revision: NoteRevision,
    revisionId: string,
    commit: {
      expectedTargetPath: string;
      aadPath: string;
      noteContent: string;
      revisionMarkdown: string;
    },
  ) => Promise<{ ok: boolean; head?: { currentRevisionId: string | null } }>;
};

async function restoreWithOrphanOnDeviceA(storage: VaultUnderTest, userId: string) {
  await storage.write(userId, "doc.md", "original");
  const head = await storage.getNoteHead(userId, "doc.md");
  const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
    (row) => row.operation === "create",
  )!;
  await storage.delete(userId, "doc.md");
  const tombstone = await storage.getNoteHeadById(userId, head!.noteId);
  expect(tombstone?.deleted).toBe(true);
  const deleteRev = (await storage.listRevisions(userId, head!.noteId)).find(
    (row) => row.operation === "delete",
  )!;

  const orphanUpdate = createNoteRevision({
    noteId: head!.noteId,
    revisionId: `orphan-${randomUUID()}`,
    path: "doc.md",
    markdown: "unapplied remote update",
    operation: "update",
    parentRevisionIds: [createRevision.revisionId],
  });
  await storage.storeOrphanRevision(userId, orphanUpdate);

  const restored = await storage.restoreRevision(userId, createRevision.revisionId);
  expect(restored.path).toBe("doc.md");
  expect(await storage.read(userId, "doc.md")).toBe("original");

  const history = await storage.listRevisions(userId, head!.noteId);
  const restoreRev = history.find(
    (row) => row.meta?.restoredFromRevisionId === createRevision.revisionId,
  );
  expect(restoreRev?.parentRevisionIds).toEqual([deleteRev.revisionId]);
  expect(restoreRev?.parentRevisionIds).not.toEqual([orphanUpdate.revisionId]);

  return { createRevision, deleteRev, restoreRev: restoreRev!, tombstone: tombstone! };
}

describe("restore parents applied tombstone over orphan graph tips", () => {
  test("InMemory restore uses tombstone parent when orphan update is archived", async () => {
    const storage = new InMemoryVaultStorage();
    await restoreWithOrphanOnDeviceA(storage, `mem-${randomUUID()}`);
  });

  test("IndexedDB restore uses tombstone parent when orphan update is archived", async () => {
    const storage = new IndexedDbVaultStorage(indexedDB, `idb-orphan-${randomUUID()}`);
    await restoreWithOrphanOnDeviceA(storage, `idb-${randomUUID()}`);
  });

  test("InMemory CAS restore uses tombstone parent", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = `cas-mem-${randomUUID()}`;
    await storage.write(userId, "cas.md", "cas-body");
    const head = await storage.getNoteHead(userId, "cas.md");
    const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
      (row) => row.operation === "create",
    )!;
    await storage.delete(userId, "cas.md");
    const tombstone = await storage.getNoteHeadById(userId, head!.noteId);
    const deleteRev = (await storage.listRevisions(userId, head!.noteId)).find(
      (row) => row.operation === "delete",
    )!;
    await storage.storeOrphanRevision(
      userId,
      createNoteRevision({
        noteId: head!.noteId,
        revisionId: `orphan-cas-${randomUUID()}`,
        path: "cas.md",
        markdown: "orphan",
        operation: "update",
        parentRevisionIds: [createRevision.revisionId],
      }),
    );

    const target = await storage.previewRestoreTargetPath(userId, createRevision);
    const result = await storage.restoreRevisionSnapshotCas!(
      userId,
      createRevision,
      createRevision.revisionId,
      {
        expectedTargetPath: target,
        aadPath: target,
        noteContent: "cas-body",
        revisionMarkdown: "cas-body",
      },
    );
    expect(result.ok).toBe(true);
    const restoreRev = (await storage.listRevisions(userId, head!.noteId)).find(
      (row) => row.meta?.restoredFromRevisionId === createRevision.revisionId,
    );
    expect(restoreRev?.parentRevisionIds).toEqual([deleteRev.revisionId]);
    expect(tombstone?.deleted).toBe(true);
  });

  test("peer with tombstone head applies restored revision from batch ingest", async () => {
    const deviceA = new InMemoryVaultStorage();
    const userId = `sync-${randomUUID()}`;
    const { createRevision, deleteRev, restoreRev } = await restoreWithOrphanOnDeviceA(
      deviceA,
      userId,
    );

    const deviceB = new InMemoryVaultStorage();
    const createOnB = createNoteRevision({
      ...createRevision,
      parentRevisionIds: [],
    });
    const deleteOnB = createNoteRevision({
      ...deleteRev,
      parentRevisionIds: [createOnB.revisionId],
    });
    await ingestRevisionBatch(deviceB, userId, [createOnB, deleteOnB]);
    expect((await deviceB.getNoteHeadById(userId, createRevision.noteId))?.deleted).toBe(true);

    const counts = await ingestRevisionBatch(deviceB, userId, [restoreRev]);
    expect(counts.applied).toBe(1);
    expect(await deviceB.read(userId, "doc.md")).toBe("original");
    const peerHead = await deviceB.getNoteHeadById(userId, createRevision.noteId);
    expect(peerHead?.deleted).toBe(false);
    expect(peerHead?.currentRevisionId).toBe(restoreRev.revisionId);
  });
});