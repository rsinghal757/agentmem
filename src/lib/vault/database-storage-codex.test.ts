import { describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { vaultNoteRevisions, vaultNotes } from "@/db/schema";
import { DatabaseVaultStorage } from "./database-storage";
import { validateLinearRevisionChain } from "./note-revision-engine";

type NoteRow = {
  id: number;
  userId: string;
  noteId: string;
  path: string;
  content: string;
  currentRevisionId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type RevRow = {
  revisionId: string;
  userId: string;
  noteId: string;
  parentRevisionIds: string;
  operation: string;
  content: string;
  path: string;
  schemaVersion: number;
  meta: string | null;
  createdAt: Date;
};

function cloneNotes(notes: NoteRow[]): NoteRow[] {
  return notes.map((n) => ({ ...n }));
}

function cloneRevisions(revisions: RevRow[]): RevRow[] {
  return revisions.map((r) => ({ ...r }));
}

function createMockVaultDb(options?: {
  failVaultNotesUpsertOnRestore?: boolean;
  vanishRowOnUpdate?: boolean;
}) {
  let notes: NoteRow[] = [];
  let revisions: RevRow[] = [];
  let nextRowId = 1;

  let txnNotes: NoteRow[] | null = null;
  let txnRevisions: RevRow[] | null = null;
  let vanishHeadUpdatesRemaining = options?.vanishRowOnUpdate ? 1 : 0;
  let sharedNoteAdvisoryTail = Promise.resolve();

  function matchNoteWhere(row: NoteRow, clause: unknown): boolean {
    const chunks = Array.isArray(clause) ? clause : [clause];
    return chunks.every((c) => {
      if (!c || typeof c !== "object") return true;
      const col = (c as { column?: { name: string } }).column?.name;
      const val = (c as { value?: unknown }).value;
      if (col === "user_id" && val !== row.userId) return false;
      if (col === "path" && val !== row.path) return false;
      if (col === "note_id" && val !== row.noteId) return false;
      if (col === "id" && val !== row.id) return false;
      return true;
    });
  }

  function matchRevisionWhere(row: RevRow, clause: unknown): boolean {
    const chunks = Array.isArray(clause) ? clause : [clause];
    return chunks.every((c) => {
      if (!c || typeof c !== "object") return true;
      const col = (c as { column?: { name: string } }).column?.name;
      const val = (c as { value?: unknown }).value;
      if (col === "user_id" && val !== row.userId) return false;
      if (col === "note_id" && val !== row.noteId) return false;
      if (col === "revision_id" && val !== row.revisionId) return false;
      return true;
    });
  }

  function buildSelect(useStaging: boolean) {
    const sourceNotes = () => (useStaging ? txnNotes! : notes);
    const sourceRevisions = () => (useStaging ? txnRevisions! : revisions);

    return {
      from(table: typeof vaultNotes | typeof vaultNoteRevisions) {
        return {
          where(clause: unknown) {
            return {
              limit() {
                const rows =
                  table === vaultNotes
                    ? sourceNotes().filter((r) => matchNoteWhere(r, clause))
                    : sourceRevisions().filter((r) => matchRevisionWhere(r, clause));
                return Object.assign(Promise.resolve(rows), {
                  for: async () => rows,
                });
              },
              orderBy() {
                const rows = sourceRevisions().filter((r) =>
                  matchRevisionWhere(r, clause),
                );
                return Promise.resolve(
                  [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
                );
              },
            };
          },
        };
      },
    };
  }

  function buildTx() {
    const advisoryReleases: Array<() => void> = [];

    const tx = {
      async execute(query: unknown) {
        const text = String(query);
        if (!text.includes("pg_advisory_xact_lock")) return;
        if (!text.includes("vault:note:")) return;
        const prev = sharedNoteAdvisoryTail;
        let release!: () => void;
        sharedNoteAdvisoryTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await prev;
        txnRevisions = cloneRevisions(revisions);
        txnNotes = cloneNotes(notes);
        advisoryReleases.push(release);
      },
      releaseAdvisoryLocks() {
        for (const release of advisoryReleases) release();
        advisoryReleases.length = 0;
      },
      select: () => buildSelect(true),
      insert(table: typeof vaultNotes | typeof vaultNoteRevisions) {
        return {
          values(payload: Record<string, unknown>) {
            if (table === vaultNoteRevisions) {
              const row: RevRow = {
                revisionId: payload.revisionId as string,
                userId: payload.userId as string,
                noteId: payload.noteId as string,
                parentRevisionIds: payload.parentRevisionIds as string,
                operation: payload.operation as string,
                content: payload.content as string,
                path: payload.path as string,
                schemaVersion: (payload.schemaVersion as number) ?? 1,
                meta: (payload.meta as string | null) ?? null,
                createdAt: (payload.createdAt as Date) ?? new Date(),
              };
              const duplicate = txnRevisions!.find(
                (existing) =>
                  existing.userId === row.userId &&
                  existing.noteId === row.noteId &&
                  existing.parentRevisionIds === row.parentRevisionIds,
              );
              if (duplicate) {
                throw new Error(
                  "duplicate key value violates unique constraint vault_note_revisions_note_parent_unique",
                );
              }
              txnRevisions!.push(row);
              return Promise.resolve();
            }

            return {
              onConflictDoUpdate(config: {
                set: Record<string, unknown>;
              }) {
                if (options?.failVaultNotesUpsertOnRestore) {
                  throw new Error("simulated vault_notes failure");
                }
                const userId = payload.userId as string;
                const path = payload.path as string;
                const existing = txnNotes!.find(
                  (n) => n.userId === userId && n.path === path,
                );
                const applyReturning = (row: NoteRow) => ({
                  returning: async () => [row],
                });

                if (existing) {
                  Object.assign(existing, config.set);
                  return applyReturning(existing);
                }

                const row: NoteRow = {
                  id: nextRowId++,
                  userId,
                  noteId: payload.noteId as string,
                  path,
                  content: payload.content as string,
                  currentRevisionId: (payload.currentRevisionId as string | null) ?? null,
                  createdAt: (payload.createdAt as Date) ?? new Date(),
                  updatedAt: (payload.updatedAt as Date) ?? new Date(),
                };
                txnNotes!.push(row);
                return applyReturning(row);
              },
              returning: async () => {
                const userId = payload.userId as string;
                const path = payload.path as string;
                const conflict = txnNotes!.find(
                  (n) => n.userId === userId && n.path === path,
                );
                if (conflict) {
                  Object.assign(conflict, {
                    content: payload.content,
                    updatedAt: payload.updatedAt ?? new Date(),
                  });
                  return [conflict];
                }
                const row: NoteRow = {
                  id: nextRowId++,
                  userId,
                  noteId: payload.noteId as string,
                  path,
                  content: payload.content as string,
                  currentRevisionId: (payload.currentRevisionId as string | null) ?? null,
                  createdAt: (payload.createdAt as Date) ?? new Date(),
                  updatedAt: (payload.updatedAt as Date) ?? new Date(),
                };
                txnNotes!.push(row);
                return [row];
              },
            };
          },
        };
      },
      update() {
        return {
          set(values: Record<string, unknown>) {
            return {
              where(clause: unknown) {
                if (vanishHeadUpdatesRemaining > 0) {
                  vanishHeadUpdatesRemaining -= 1;
                  return { returning: async () => [] as NoteRow[] };
                }
                const updated: NoteRow[] = [];
                for (const row of txnNotes!) {
                  if (matchNoteWhere(row, clause)) {
                    if (values.content !== undefined) row.content = values.content as string;
                    if (values.currentRevisionId !== undefined) {
                      row.currentRevisionId = values.currentRevisionId as string;
                    }
                    if (values.path !== undefined) row.path = values.path as string;
                    if (values.updatedAt !== undefined) {
                      row.updatedAt = values.updatedAt as Date;
                    }
                    updated.push(row);
                  }
                }
                return { returning: async () => updated };
              },
            };
          },
        };
      },
      delete(table: typeof vaultNotes) {
        return {
          where(clause: unknown) {
            const removed =
              table === vaultNotes
                ? txnNotes!.filter((row) => matchNoteWhere(row, clause))
                : [];
            if (table === vaultNotes) {
              txnNotes = txnNotes!.filter((row) => !matchNoteWhere(row, clause));
            }
            return { returning: async () => removed };
          },
        };
      },
    };
    return tx;
  }

  const db = {
    select(fields?: unknown) {
      if (fields && typeof fields === "object" && "content" in (fields as object)) {
        return {
          from() {
            return {
              where(clause: unknown) {
                return {
                  limit() {
                    return Promise.resolve(
                      notes
                        .filter((r) => matchNoteWhere(r, clause))
                        .map((r) => ({ content: r.content })),
                    );
                  },
                };
              },
            };
          },
        };
      }
      return buildSelect(false);
    },
    async transaction<T>(fn: (tx: ReturnType<typeof buildTx>) => Promise<T>): Promise<T> {
      txnNotes = cloneNotes(notes);
      txnRevisions = cloneRevisions(revisions);
      vanishHeadUpdatesRemaining = options?.vanishRowOnUpdate ? 1 : 0;
      const tx = buildTx();
      try {
        const result = await fn(tx);
        notes = txnNotes;
        revisions = txnRevisions;
        return result;
      } finally {
        tx.releaseAdvisoryLocks();
        txnNotes = null;
        txnRevisions = null;
      }
    },
  };

  function seedNote(row: Omit<NoteRow, "id">) {
    notes.push({ ...row, id: nextRowId++ });
  }

  function seedRevision(row: Omit<RevRow, "createdAt"> & { createdAt?: Date }) {
    revisions.push({
      ...row,
      createdAt: row.createdAt ?? new Date(),
    });
  }

  return { db, readNotes: () => notes, readRevisions: () => revisions, seedNote, seedRevision };
}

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