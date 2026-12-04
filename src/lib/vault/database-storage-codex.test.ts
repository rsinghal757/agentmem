import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { DatabaseVaultStorage } from "./database-storage";
import { createMockVaultDb } from "./mock-vault-db";
import { validateLinearRevisionChain } from "./note-revision-engine";

describe("DatabaseVaultStorage Codex regressions", () => {
  test("write upsert loser records update revision on winning note id", async () => {
    const userId = `db-upsert-${randomUUID()}`;
    const winningNoteId = randomUUID();
    const createRevisionId = randomUUID();
    const mock = createMockVaultDb();
    mock.seedNote({
      userId,
      noteId: winningNoteId,
      path: "race.md",
      content: "winner",
      currentRevisionId: createRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId: winningNoteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "winner",
      path: "race.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await storage.write(userId, "race.md", "loser payload");

    const revs = await storage.listRevisions(userId, winningNoteId);
    expect(revs.filter((r) => r.operation === "create")).toHaveLength(1);
    expect(revs.at(-1)?.operation).toBe("update");
    expect(revs.at(-1)?.noteId).toBe(winningNoteId);
    expect(revs.at(-1)?.markdown).toBe("loser payload");
  });

  test("write does not record update revision when head row update affects zero rows", async () => {
    const userId = `db-write-orphan-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const mock = createMockVaultDb({ vanishRowOnUpdate: true });
    mock.seedNote({
      userId,
      noteId,
      path: "stale.md",
      content: "old",
      currentRevisionId: createRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "old",
      path: "stale.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await storage.write(userId, "stale.md", "new");

    const revs = await storage.listRevisions(userId, noteId);
    expect(revs).toHaveLength(2);
    expect(revs.filter((r) => r.operation === "update" && r.markdown === "new")).toHaveLength(1);
    expect(await storage.read(userId, "stale.md")).toBe("new");
  });

  test("restore chains parent to locked live head when note still exists", async () => {
    const userId = `db-restore-parent-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const updateRevisionId = randomUUID();
    const mock = createMockVaultDb();
    mock.seedNote({
      userId,
      noteId,
      path: "live.md",
      content: "latest",
      currentRevisionId: updateRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "v1",
      path: "live.md",
      schemaVersion: 1,
      meta: null,
    });
    mock.seedRevision({
      revisionId: updateRevisionId,
      userId,
      noteId,
      parentRevisionIds: JSON.stringify([createRevisionId]),
      operation: "update",
      content: "latest",
      path: "live.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    const restored = await storage.restoreRevision(userId, createRevisionId);
    expect(restored.path).toBe("live.md");
    const revs = await storage.listRevisions(userId, noteId);
    const restoreRev = revs.find((r) => r.meta?.restoredFromRevisionId === createRevisionId);
    expect(restoreRev?.parentRevisionIds).toEqual([updateRevisionId]);
  });

  test("overlapping restores on deleted note chain parents sequentially", async () => {
    const userId = `db-concurrent-restore-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const deleteRevisionId = randomUUID();
    const mock = createMockVaultDb();
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "v1",
      path: "gone.md",
      schemaVersion: 1,
      meta: null,
    });
    mock.seedRevision({
      revisionId: deleteRevisionId,
      userId,
      noteId,
      parentRevisionIds: JSON.stringify([createRevisionId]),
      operation: "delete",
      content: "v1",
      path: "gone.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await storage.restoreRevision(userId, createRevisionId);
    await storage.restoreRevision(userId, createRevisionId);

    const revs = await storage.listRevisions(userId, noteId);
    const restores = revs.filter((r) => r.meta?.restoredFromRevisionId === createRevisionId);
    expect(restores).toHaveLength(2);
    expect(restores[0]?.parentRevisionIds).toEqual([deleteRevisionId]);
    expect(restores[1]?.parentRevisionIds).toEqual([restores[0]!.revisionId]);
    expect(validateLinearRevisionChain(revs)).toBe(true);
  });

  test("move and restore refresh hosted search derived fields", async () => {
    const userId = `db-search-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const mock = createMockVaultDb();
    mock.seedNote({
      userId,
      noteId,
      path: "alpha.md",
      content: "---\ntitle: Alpha\n---\n\nHello search.",
      currentRevisionId: createRevisionId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "---\ntitle: Alpha\n---\n\nHello search.",
      path: "alpha.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await storage.write(userId, "alpha.md", "---\ntitle: Alpha\n---\n\nUpdated body.");
    let row = mock.readNotes().find((n) => n.noteId === noteId);
    expect(row?.searchBody).toBeTruthy();
    expect(row?.title).toBe("Alpha");

    const head = await storage.moveNote(userId, "alpha.md", "beta.md");
    expect(head.path).toBe("beta.md");
    row = mock.readNotes().find((n) => n.noteId === noteId);
    expect(row?.path).toBe("beta.md");
    expect(row?.searchBody).toBeTruthy();

    const history = await storage.listRevisions(userId, noteId);
    const createRev = history.find((r) => r.operation === "create");
    expect(createRev).toBeDefined();
    await storage.delete(userId, "beta.md");

    await storage.restoreRevision(userId, createRev!.revisionId);
    row = mock.readNotes().find((n) => n.noteId === noteId);
    expect(row?.path).toBe("alpha.md");
    expect(String(row?.searchBody ?? "").toLowerCase()).toContain("hello");
  });

  test("restore rolls back revision when vault_notes upsert fails", async () => {
    const userId = `db-restore-atomic-${randomUUID()}`;
    const noteId = randomUUID();
    const createRevisionId = randomUUID();
    const mock = createMockVaultDb({ failVaultNotesUpsertOnRestore: true });
    mock.seedRevision({
      revisionId: createRevisionId,
      userId,
      noteId,
      parentRevisionIds: "[]",
      operation: "create",
      content: "history body",
      path: "gone.md",
      schemaVersion: 1,
      meta: null,
    });

    const storage = new DatabaseVaultStorage(async () => mock.db as never);
    await expect(storage.restoreRevision(userId, createRevisionId)).rejects.toThrow(
      "simulated vault_notes failure",
    );

    expect(mock.readRevisions()).toHaveLength(1);
    expect(mock.readRevisions()[0]?.revisionId).toBe(createRevisionId);
    expect(await storage.getNoteHead(userId, "gone.md")).toBeNull();
  });
});

if (process.env.DATABASE_URL) {
  describe("DatabaseVaultStorage live Postgres", () => {
    test("concurrent writes at same path yield one create revision", async () => {
      const userId = `pg-race-${randomUUID()}`;
      const path = `race-${randomUUID()}.md`;
      const storage = new DatabaseVaultStorage();

      await Promise.all([
        storage.write(userId, path, "writer-a"),
        storage.write(userId, path, "writer-b"),
      ]);

      const head = await storage.getNoteHead(userId, path);
      expect(head).not.toBeNull();
      const revisions = await storage.listRevisions(userId, head!.noteId);
      expect(revisions.filter((r) => r.operation === "create")).toHaveLength(1);
      expect(revisions.length).toBeGreaterThanOrEqual(2);

      await storage.delete(userId, path);
    });
  });
}