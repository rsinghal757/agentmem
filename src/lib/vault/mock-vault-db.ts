import { vaultNoteRevisions, vaultNotes } from "@/db/schema";

type NoteRow = {
  id: number;
  userId: string;
  noteId: string;
  path: string;
  content: string;
  currentRevisionId: string | null;
  createdAt: Date;
  updatedAt: Date;
  title?: string | null;
  tags?: string | null;
  noteType?: string | null;
  wikilinks?: string | null;
  wordCount?: number | null;
  searchBody?: string | null;
  embeddingJson?: string | null;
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

function collectEqFilters(clause: unknown, out: Map<string, unknown>): void {
  if (!clause || typeof clause !== "object") return;
  if ("queryChunks" in clause) {
    const chunks = (clause as { queryChunks: unknown[] }).queryChunks;
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (chunk && typeof chunk === "object" && "name" in chunk) {
        const col = (chunk as { name: string }).name;
        for (let j = i + 1; j < chunks.length; j += 1) {
          const next = chunks[j];
          if (
            next &&
            typeof next === "object" &&
            "value" in next &&
            (typeof (next as { value: unknown }).value === "string" ||
              typeof (next as { value: unknown }).value === "number")
          ) {
            out.set(col, (next as { value: string | number }).value);
            break;
          }
        }
      }
      collectEqFilters(chunk, out);
    }
  }
}

function matchRow(
  row: Record<string, unknown>,
  clause: unknown,
  columnToField: Record<string, string>,
): boolean {
  const filters = new Map<string, unknown>();
  collectEqFilters(clause, filters);
  if (filters.size === 0) return true;
  for (const [col, val] of filters) {
    const field = columnToField[col];
    if (field && row[field] !== val) return false;
  }
  return true;
}

const NOTE_COLUMNS: Record<string, string> = {
  user_id: "userId",
  path: "path",
  note_id: "noteId",
  id: "id",
  content: "content",
};

const REVISION_COLUMNS: Record<string, string> = {
  user_id: "userId",
  note_id: "noteId",
  revision_id: "revisionId",
  content: "content",
};

export function createMockVaultDb(options?: {
  failVaultNotesUpsertOnRestore?: boolean;
  vanishRowOnUpdate?: boolean;
  onLockEvent?: (event: "advisory" | "for_update") => void;
}) {
  let notes: NoteRow[] = [];
  let revisions: RevRow[] = [];
  let nextRowId = 1;

  let txnNotes: NoteRow[] | null = null;
  let txnRevisions: RevRow[] | null = null;
  let vanishHeadUpdatesRemaining = options?.vanishRowOnUpdate ? 1 : 0;
  let sharedNoteAdvisoryTail = Promise.resolve();

  function matchNoteWhere(row: NoteRow, clause: unknown): boolean {
    return matchRow(row, clause, NOTE_COLUMNS);
  }

  function matchRevisionWhere(row: RevRow, clause: unknown): boolean {
    return matchRow(row, clause, REVISION_COLUMNS);
  }

  function buildSelect(useStaging: boolean) {
    const sourceNotes = () => (useStaging ? txnNotes! : notes);
    const sourceRevisions = () => (useStaging ? txnRevisions! : revisions);

    return {
      from(table: typeof vaultNotes | typeof vaultNoteRevisions) {
        return {
          where(clause: unknown) {
            const rowsForClause = () =>
              table === vaultNotes
                ? sourceNotes().filter((r) => matchNoteWhere(r, clause))
                : sourceRevisions().filter((r) => matchRevisionWhere(r, clause));
            const basePromise = Promise.resolve(rowsForClause());
            return Object.assign(basePromise, {
              limit() {
                const rows = rowsForClause();
                return Object.assign(Promise.resolve(rows), {
                  for: async () => {
                    if (table === vaultNotes) options?.onLockEvent?.("for_update");
                    return rows;
                  },
                });
              },
              orderBy() {
                const rows = rowsForClause();
                return Promise.resolve(
                  [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
                );
              },
            });
          },
        };
      },
    };
  }

  function buildTx() {
    const advisoryReleases: Array<() => void> = [];

    const tx = {
      async execute(query: unknown) {
        options?.onLockEvent?.("advisory");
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
                  title: (payload.title as string | null | undefined) ?? null,
                  tags: (payload.tags as string | null | undefined) ?? null,
                  noteType: (payload.noteType as string | null | undefined) ?? null,
                  wikilinks: (payload.wikilinks as string | null | undefined) ?? null,
                  wordCount: (payload.wordCount as number | null | undefined) ?? null,
                  searchBody: (payload.searchBody as string | null | undefined) ?? null,
                  embeddingJson: (payload.embeddingJson as string | null | undefined) ?? null,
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
                  title: (payload.title as string | null | undefined) ?? null,
                  tags: (payload.tags as string | null | undefined) ?? null,
                  noteType: (payload.noteType as string | null | undefined) ?? null,
                  wikilinks: (payload.wikilinks as string | null | undefined) ?? null,
                  wordCount: (payload.wordCount as number | null | undefined) ?? null,
                  searchBody: (payload.searchBody as string | null | undefined) ?? null,
                  embeddingJson: (payload.embeddingJson as string | null | undefined) ?? null,
                };
                txnNotes!.push(row);
                return [row];
              },
            };
          },
        };
      },
      update(table?: typeof vaultNotes | typeof vaultNoteRevisions) {
        return {
          set(values: Record<string, unknown>) {
            return {
              where(clause: unknown) {
                if (vanishHeadUpdatesRemaining > 0 && table !== vaultNoteRevisions) {
                  vanishHeadUpdatesRemaining -= 1;
                  return { returning: async () => [] as NoteRow[] };
                }
                if (table === vaultNoteRevisions) {
                  const updated: RevRow[] = [];
                  for (const row of txnRevisions!) {
                    if (matchRevisionWhere(row, clause)) {
                      if (values.content !== undefined) {
                        row.content = values.content as string;
                      }
                      updated.push(row);
                    }
                  }
                  return { returning: async () => updated };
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
                    if (values.title !== undefined) row.title = values.title as string | null;
                    if (values.tags !== undefined) row.tags = values.tags as string | null;
                    if (values.noteType !== undefined) row.noteType = values.noteType as string | null;
                    if (values.wikilinks !== undefined) {
                      row.wikilinks = values.wikilinks as string | null;
                    }
                    if (values.wordCount !== undefined) {
                      row.wordCount = values.wordCount as number | null;
                    }
                    if (values.searchBody !== undefined) {
                      row.searchBody = values.searchBody as string | null;
                    }
                    if (values.embeddingJson !== undefined) {
                      row.embeddingJson = values.embeddingJson as string | null;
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

  function applyNoteUpdate(clause: unknown, values: Record<string, unknown>): NoteRow[] {
    const updated: NoteRow[] = [];
    for (const row of notes) {
      if (!matchNoteWhere(row, clause)) continue;
      if (values.content !== undefined) row.content = values.content as string;
      if (values.title !== undefined) row.title = values.title as string | null;
      if (values.tags !== undefined) row.tags = values.tags as string | null;
      if (values.noteType !== undefined) row.noteType = values.noteType as string | null;
      if (values.wikilinks !== undefined) row.wikilinks = values.wikilinks as string | null;
      if (values.wordCount !== undefined) row.wordCount = values.wordCount as number | null;
      if (values.searchBody !== undefined) row.searchBody = values.searchBody as string | null;
      if (values.embeddingJson !== undefined) {
        row.embeddingJson = values.embeddingJson as string | null;
      }
      if (values.updatedAt !== undefined) row.updatedAt = values.updatedAt as Date;
      updated.push(row);
    }
    return updated;
  }

  function applyRevisionUpdate(clause: unknown, values: Record<string, unknown>): RevRow[] {
    const updated: RevRow[] = [];
    for (const row of revisions) {
      if (!matchRevisionWhere(row, clause)) continue;
      if (values.content !== undefined) row.content = values.content as string;
      updated.push(row);
    }
    return updated;
  }

  const db = {
    update(table: typeof vaultNotes | typeof vaultNoteRevisions) {
      return {
        set(values: Record<string, unknown>) {
          return {
            where(clause: unknown) {
              return {
                returning: async () => {
                  if (table === vaultNotes) {
                    return applyNoteUpdate(clause, values).map((row) => ({ id: row.id }));
                  }
                  return applyRevisionUpdate(clause, values).map((row) => ({
                    revisionId: row.revisionId,
                  }));
                },
              };
            },
          };
        },
      };
    },
    delete(table: typeof vaultNotes | typeof vaultNoteRevisions) {
      return {
        where(clause: unknown) {
          const removed =
            table === vaultNotes
              ? notes.filter((row) => matchNoteWhere(row, clause))
              : revisions.filter((row) => matchRevisionWhere(row, clause));
          if (table === vaultNotes) {
            notes = notes.filter((row) => !matchNoteWhere(row, clause));
          } else {
            revisions = revisions.filter((row) => !matchRevisionWhere(row, clause));
          }
          return {
            returning: async () =>
              table === vaultNotes
                ? removed.map((row) => ({ revisionId: (row as RevRow).revisionId }))
                : removed.map((row) => ({ revisionId: (row as RevRow).revisionId })),
          };
        },
      };
    },
    select(fields?: unknown) {
      if (fields && typeof fields === "object") {
        const projection = fields as Record<string, unknown>;
        return {
          from(table: typeof vaultNotes | typeof vaultNoteRevisions) {
            return {
              where(clause: unknown) {
                const rows =
                  table === vaultNotes
                    ? notes.filter((r) => matchNoteWhere(r, clause))
                    : revisions.filter((r) => matchRevisionWhere(r, clause));
                const projected = rows.map((row) => {
                  const out: Record<string, unknown> = {};
                  for (const [alias, value] of Object.entries(projection)) {
                    if (value === vaultNotes.content) out[alias] = (row as NoteRow).content;
                    if (value === vaultNotes.path) out[alias] = (row as NoteRow).path;
                    if (value === vaultNotes.noteId) out[alias] = (row as NoteRow).noteId;
                    if (value === vaultNotes.title) out[alias] = (row as NoteRow).title ?? null;
                    if (value === vaultNotes.tags) out[alias] = (row as NoteRow).tags ?? null;
                    if (value === vaultNotes.searchBody) {
                      out[alias] = (row as NoteRow).searchBody ?? null;
                    }
                    if (value === vaultNotes.embeddingJson) {
                      out[alias] = (row as NoteRow).embeddingJson ?? null;
                    }
                    if (value === vaultNotes.currentRevisionId) {
                      // Preserve alias so callers projecting `currentRevisionId`
                      // and legacy `revisionId` both work.
                      out[alias] = (row as NoteRow).currentRevisionId ?? null;
                    }
                    if (value === vaultNotes.createdAt) {
                      out[alias] = (row as NoteRow).createdAt;
                    }
                    if (value === vaultNotes.updatedAt) {
                      out[alias] = (row as NoteRow).updatedAt;
                    }
                    if (value === vaultNoteRevisions.content) {
                      out[alias] = (row as RevRow).content;
                    }
                  }
                  return out;
                });
                const basePromise = Promise.resolve(projected);
                return Object.assign(basePromise, {
                  limit() {
                    return Promise.resolve(projected);
                  },
                });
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