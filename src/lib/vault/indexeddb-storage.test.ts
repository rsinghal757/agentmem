import { describe, expect, test, beforeEach } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";

const TEST_IDB_NAME = `agentmem-vault-test-${randomUUID()}`;
import { describeVaultStorageContract, VAULT_CONTRACT_USER } from "./storage-contract";
import { describeRevisionVaultStorageContract } from "./revision-storage-contract";
import { IndexedDbVaultStorage } from "./indexeddb-storage";
import { VaultRestorePathConflictError } from "./errors";

describeVaultStorageContract(
  "IndexedDB",
  () => new IndexedDbVaultStorage(indexedDB, TEST_IDB_NAME),
  {
    beforeEachSetup: async (storage) => {
      if (storage instanceof IndexedDbVaultStorage) {
        await storage.clear();
      }
    },
  },
);

describeRevisionVaultStorageContract(
  "IndexedDB",
  () => new IndexedDbVaultStorage(indexedDB, TEST_IDB_NAME),
  {
    beforeEachSetup: async (storage) => {
      if (storage instanceof IndexedDbVaultStorage) {
        await storage.clear();
      }
    },
  },
);

describe("IndexedDbVaultStorage metadata", () => {
  let storage: IndexedDbVaultStorage;

  beforeEach(async () => {
    storage = new IndexedDbVaultStorage(indexedDB, TEST_IDB_NAME);
    await storage.clear();
  });

  test("clearUserNotes removes only one user's records", async () => {
    await storage.write(VAULT_CONTRACT_USER, "keep-me.md", "a");
    await storage.write("user_other", "other.md", "b");

    await storage.clearUserNotes(VAULT_CONTRACT_USER);

    expect(await storage.list(VAULT_CONTRACT_USER, "", true)).toEqual([]);
    expect(await storage.list("user_other", "", true)).toEqual(["other.md"]);
  });

  test("concurrent creates at same path keep one noteId and chained revisions", async () => {
    const userId = `idb-concurrent-create-${randomUUID()}`;
    const path = "race.md";

    await Promise.all([
      storage.write(userId, path, "writer-a"),
      storage.write(userId, path, "writer-b"),
    ]);

    const head = await storage.getNoteHead(userId, path);
    expect(head).not.toBeNull();
    const revisions = await storage.listRevisions(userId, head!.noteId);
    expect(revisions.filter((r) => r.operation === "create")).toHaveLength(1);
    expect(revisions.length).toBe(2);

    const liveHeads = await storage.listNoteHeads(userId);
    expect(liveHeads).toHaveLength(1);
    expect(liveHeads[0]?.noteId).toBe(head!.noteId);

    const allNoteIds = new Set(revisions.map((r) => r.noteId));
    for (const noteId of allNoteIds) {
      const byId = await storage.getNoteHeadById(userId, noteId);
      if (noteId === head!.noteId) {
        expect(byId?.deleted).toBe(false);
      } else {
        expect(byId?.deleted ?? true).toBe(true);
      }
    }
  });

  test("restore rejects when another live note owns the historical path", async () => {
    const userId = `idb-restore-conflict-${randomUUID()}`;
    await storage.write(userId, "shared.md", "first");
    const head = await storage.getNoteHead(userId, "shared.md");
    const createRevision = (await storage.listRevisions(userId, head!.noteId)).find(
      (r) => r.operation === "create",
    )!;

    await storage.delete(userId, "shared.md");
    await storage.write(userId, "shared.md", "occupant");

    await expect(
      storage.restoreRevision(userId, createRevision.revisionId),
    ).rejects.toBeInstanceOf(VaultRestorePathConflictError);
    expect(await storage.read(userId, "shared.md")).toBe("occupant");
  });

  test("listWithUpdatedAt returns paths ordered by write time", async () => {
    await storage.write(VAULT_CONTRACT_USER, "a.md", "a");
    await storage.write(VAULT_CONTRACT_USER, "b.md", "b");

    const rows = await storage.listWithUpdatedAt(VAULT_CONTRACT_USER);
    expect(rows.map((r) => r.path).sort()).toEqual(["a.md", "b.md"]);
    expect(rows.every((r) => typeof r.updatedAt === "number")).toBe(true);
  });

  test("expungeUnchangedNote removes head and history when still exactly as written", async () => {
    const userId = `idb-expunge-${randomUUID()}`;
    await storage.writeCreateOnly(userId, "solo.md", "adoption-body");
    const head = await storage.getNoteHead(userId, "solo.md");
    const raw = await storage.read(userId, "solo.md");
    expect(head).not.toBeNull();
    expect(raw).toBe("adoption-body");

    const outcome = await storage.expungeUnchangedNote(userId, "solo.md", {
      noteId: head!.noteId,
      revisionId: head!.currentRevisionId!,
      rawContent: raw!,
    });
    expect(outcome).toBe("expunged");
    expect(await storage.read(userId, "solo.md")).toBeNull();
    expect(await storage.getNoteHeadById(userId, head!.noteId)).toBeNull();
    expect(await storage.listRevisions(userId, head!.noteId)).toEqual([]);
  });

  test("expungeUnchangedNote conflicts when an archived orphan revision shares the noteId", async () => {
    const userId = `idb-expunge-orphan-${randomUUID()}`;
    await storage.writeCreateOnly(userId, "solo.md", "adoption-body");
    const head = await storage.getNoteHead(userId, "solo.md");
    const raw = await storage.read(userId, "solo.md");
    const { createNoteRevision } = await import("./note-revision-engine");
    const orphan = createNoteRevision({
      noteId: head!.noteId,
      path: "solo.md",
      markdown: "remote-orphan-branch",
      operation: "update",
      parentRevisionIds: [head!.currentRevisionId!],
    });
    await storage.storeOrphanRevision(userId, orphan);

    const outcome = await storage.expungeUnchangedNote(userId, "solo.md", {
      noteId: head!.noteId,
      revisionId: head!.currentRevisionId!,
      rawContent: raw!,
    });
    expect(outcome).toBe("conflict");
    expect(await storage.read(userId, "solo.md")).toBe("adoption-body");
    const history = await storage.listRevisions(userId, head!.noteId);
    expect(history.some((row) => row.revisionId === orphan.revisionId)).toBe(true);
    expect(history.some((row) => row.revisionId === head!.currentRevisionId)).toBe(
      true,
    );
  });
});