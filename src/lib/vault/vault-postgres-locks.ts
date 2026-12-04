import { sql, type SQL } from "drizzle-orm";

/**
 * Global hosted-vault lock order (all mutations must follow this to avoid deadlocks):
 * 1. Transaction-scoped advisory locks (`pg_advisory_xact_lock`), sorted lexicographically
 *    by lock key (`vault:note:…` before `vault:path:…`, then by user/path/id).
 * 2. Row locks (`SELECT … FOR UPDATE`) on `vault_notes`, paths sorted then note ids sorted.
 *
 * Delete and restore both take the note-id advisory lock so they serialize on one identity.
 */
type TxExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

export type VaultMutationLockKeys = {
  noteIds?: Iterable<string>;
  paths?: Iterable<string>;
};

function lockKey(prefix: "vault:note" | "vault:path", userId: string, suffix: string): string {
  return `${prefix}:${userId}:${suffix}`;
}

export function planVaultAdvisoryLockKeys(
  userId: string,
  keys: VaultMutationLockKeys,
): string[] {
  const planned: string[] = [];
  for (const noteId of keys.noteIds ?? []) {
    planned.push(lockKey("vault:note", userId, noteId));
  }
  for (const path of keys.paths ?? []) {
    planned.push(lockKey("vault:path", userId, path));
  }
  return [...new Set(planned)].sort((a, b) => a.localeCompare(b));
}

export async function acquireVaultMutationAdvisoryLocks(
  tx: TxExecutor,
  userId: string,
  keys: VaultMutationLockKeys,
): Promise<void> {
  for (const key of planVaultAdvisoryLockKeys(userId, keys)) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
  }
}

/** @deprecated Prefer acquireVaultMutationAdvisoryLocks for correct ordering. */
export async function acquireVaultNoteAdvisoryLock(
  tx: TxExecutor,
  userId: string,
  noteId: string,
): Promise<void> {
  await acquireVaultMutationAdvisoryLocks(tx, userId, { noteIds: [noteId] });
}

/** @deprecated Prefer acquireVaultMutationAdvisoryLocks for correct ordering. */
export async function acquireVaultPathAdvisoryLock(
  tx: TxExecutor,
  userId: string,
  path: string,
): Promise<void> {
  await acquireVaultMutationAdvisoryLocks(tx, userId, { paths: [path] });
}

export function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}