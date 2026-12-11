import { describe, expect, test, beforeEach } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { InMemoryVaultStorage } from "./memory-storage";
import { VaultRestorePathConflictError } from "./errors";
import { revisionAfterPathUpsert } from "./note-revision-engine";

describe("Codex PR66 revision regressions", () => {
  let storage: InMemoryVaultStorage;
  let userId: string;

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
    userId = `codex-regression-${randomUUID()}`;
  });

  test("IndexedDB restore rejects overwriting a different live note at historical path", async () => {
    const idb = new IndexedDbVaultStorage(indexedDB, `idb-codex-${randomUUID()}`);
    await idb.clear();
    const uid = `idb-restore-overwrite-${randomUUID()}`;
    await idb.write(uid, "slot.md", "original");
    const head = await idb.getNoteHead(uid, "slot.md");
    const createRevision = (await idb.listRevisions(uid, head!.noteId)).find(
      (r) => r.operation === "create",
    )!;

    await idb.delete(uid, "slot.md");
    await idb.write(uid, "slot.md", "replacement");

    await expect(idb.restoreRevision(uid, createRevision.revisionId)).rejects.toBeInstanceOf(
      VaultRestorePathConflictError,
    );
    expect(await idb.read(uid, "slot.md")).toBe("replacement");
    const replacementHead = await idb.getNoteHead(uid, "slot.md");
    expect(replacementHead?.noteId).not.toBe(head!.noteId);
  });

  test("restore rejects when another live note occupies the historical path", async () => {
    await storage.write(userId, "slot.md", "original");
    const head = await storage.getNoteHead(userId, "slot.md");
    const history = await storage.listRevisions(userId, head!.noteId);
    const createRevision = history.find((r) => r.operation === "create")!;

    await storage.delete(userId, "slot.md");
    await storage.write(userId, "slot.md", "replacement");

    await expect(
      storage.restoreRevision(userId, createRevision.revisionId),
    ).rejects.toBeInstanceOf(VaultRestorePathConflictError);

    expect(await storage.read(userId, "slot.md")).toBe("replacement");
  });

  test("getRevision and restoreRevision work after delete", async () => {
    await storage.write(userId, "gone.md", "history");
    const head = await storage.getNoteHead(userId, "gone.md");
    const revisions = await storage.listRevisions(userId, head!.noteId);
    const createRevision = revisions.find((r) => r.operation === "create")!;

    await storage.delete(userId, "gone.md");
    expect(await storage.getNoteHead(userId, "gone.md")).toBeNull();

    const fetched = await storage.getRevision(userId, createRevision.revisionId);
    expect(fetched?.markdown).toBe("history");

    await storage.write(userId, "gone.md", "blocker");
    await expect(
      storage.restoreRevision(userId, createRevision.revisionId),
    ).rejects.toBeInstanceOf(VaultRestorePathConflictError);

    await storage.delete(userId, "gone.md");
    const restored = await storage.restoreRevision(userId, createRevision.revisionId);
    expect(restored.noteId).toBe(head!.noteId);
    expect(await storage.read(userId, "gone.md")).toBe("history");
  });

  test("IndexedDB restore after move and delete clears tombstone at new path", async () => {
    const idb = new IndexedDbVaultStorage(indexedDB, `idb-move-del-restore-${randomUUID()}`);
    await idb.clear();
    const uid = `move-del-${randomUUID()}`;
    await idb.write(uid, "old.md", "content");
    const beforeMove = await idb.getNoteHead(uid, "old.md");
    const createRevision = (await idb.listRevisions(uid, beforeMove!.noteId)).find(
      (r) => r.operation === "create",
    )!;
    await idb.moveNote(uid, "old.md", "new.md");
    await idb.delete(uid, "new.md");
    expect(await idb.getNoteHead(uid, "new.md")).toBeNull();
    const tombstone = await idb.getNoteHeadById(uid, beforeMove!.noteId);
    expect(tombstone?.deleted).toBe(true);

    const restored = await idb.restoreRevision(uid, createRevision.revisionId);
    expect(restored.path).toBe("old.md");
    expect(await idb.read(uid, "old.md")).toBe("content");
    expect(await idb.exists(uid, "new.md")).toBe(false);
    expect((await idb.getNoteHeadById(uid, beforeMove!.noteId))?.deleted).toBe(false);
  });

  test("restore after delete chains parent to the tombstone head", async () => {
    await storage.write(userId, "revive.md", "body");
    const head = await storage.getNoteHead(userId, "revive.md");
    const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
      (r) => r.operation === "create",
    )!;
    await storage.delete(userId, "revive.md");

    const tombstone = await storage.getNoteHeadById(userId, head!.noteId);
    expect(tombstone?.deleted).toBe(true);

    const restored = await storage.restoreRevision(userId, createRevision.revisionId);
    const after = await storage.listRevisions(userId, restored.noteId);
    const restoreRev = after.find((r) => r.meta?.restoredFromRevisionId === createRevision.revisionId);
    expect(restoreRev?.parentRevisionIds).toEqual([tombstone!.currentRevisionId!]);
  });

  test("path upsert plans a single create revision for the winning note id", () => {
    const winningId = randomUUID();
    const loserId = randomUUID();
    const create = revisionAfterPathUpsert({
      proposedNoteId: winningId,
      winningNoteId: winningId,
      winningCurrentRevisionId: null,
      path: "race.md",
      markdown: "winner",
    });
    const update = revisionAfterPathUpsert({
      proposedNoteId: loserId,
      winningNoteId: winningId,
      winningCurrentRevisionId: create.revisionId,
      path: "race.md",
      markdown: "loser",
    });

    expect(create.operation).toBe("create");
    expect(update.operation).toBe("update");
    expect(update.parentRevisionIds).toEqual([create.revisionId]);
    expect(update.noteId).toBe(winningId);
  });
});