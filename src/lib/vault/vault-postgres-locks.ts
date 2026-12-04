import { sql, type SQL } from "drizzle-orm";

type TxExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

function lockKey(prefix: string, userId: string, suffix: string): string {
  return `${prefix}:${userId}:${suffix}`;
}

export async function acquireVaultNoteAdvisoryLock(
  tx: TxExecutor,
  userId: string,
  noteId: string,
): Promise<void> {
  const key = lockKey("vault:note", userId, noteId);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

export async function acquireVaultPathAdvisoryLock(
  tx: TxExecutor,
  userId: string,
  path: string,
): Promise<void> {
  const key = lockKey("vault:path", userId, path);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}