import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { vaultNotes } from "@/db/schema";
import {
  acquireVaultMutationAdvisoryLocks,
  sortedUnique,
  type VaultMutationLockKeys,
} from "./vault-postgres-locks";

type DbResolver = typeof getDb;
type DbClient = NonNullable<Awaited<ReturnType<DbResolver>>>;
export type VaultLockTransaction = Parameters<Parameters<DbClient["transaction"]>[0]>[0];

export async function lockVaultNoteRowsForUpdate(
  tx: VaultLockTransaction,
  userId: string,
  keys: VaultMutationLockKeys,
): Promise<{
  byPath: Map<string, (typeof vaultNotes.$inferSelect) | undefined>;
  byNoteId: Map<string, (typeof vaultNotes.$inferSelect) | undefined>;
}> {
  const byPath = new Map<string, (typeof vaultNotes.$inferSelect) | undefined>();
  const byNoteId = new Map<string, (typeof vaultNotes.$inferSelect) | undefined>();

  for (const path of sortedUnique(keys.paths ?? [])) {
    const rows = await tx
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, path)))
      .limit(1)
      .for("update");
    byPath.set(path, rows[0]);
  }

  for (const noteId of sortedUnique(keys.noteIds ?? [])) {
    const rows = await tx
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.noteId, noteId)))
      .limit(1)
      .for("update");
    byNoteId.set(noteId, rows[0]);
  }

  return { byPath, byNoteId };
}

export async function peekVaultNoteRows(
  tx: VaultLockTransaction,
  userId: string,
  keys: VaultMutationLockKeys,
): Promise<{ noteIds: string[]; paths: string[] }> {
  const noteIds = new Set<string>(keys.noteIds ?? []);
  const paths = new Set<string>(keys.paths ?? []);

  for (const path of paths) {
    const rows = await tx
      .select()
      .from(vaultNotes)
      .where(and(eq(vaultNotes.userId, userId), eq(vaultNotes.path, path)))
      .limit(1);
    if (rows[0]) noteIds.add(rows[0].noteId);
  }

  return { noteIds: [...noteIds], paths: [...paths] };
}

export async function acquireVaultMutationLocks(
  tx: VaultLockTransaction,
  userId: string,
  keys: VaultMutationLockKeys,
): Promise<ReturnType<typeof lockVaultNoteRowsForUpdate>> {
  const expanded = await peekVaultNoteRows(tx, userId, keys);
  await acquireVaultMutationAdvisoryLocks(tx, userId, expanded);
  return lockVaultNoteRowsForUpdate(tx, userId, expanded);
}