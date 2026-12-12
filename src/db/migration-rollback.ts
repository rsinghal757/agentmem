import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { sql, type SQL } from "drizzle-orm";
import { resolveMigrationsFolder } from "./migrations-folder";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Dev-only additive migration tags after origin/main's 0000–0002 chain. */
export const DEV_ADDITIVE_MIGRATION_TAGS = [
  "0003_user_inference_settings",
  "0004_nostr_identity",
  "0005_vault_search_index",
  "0006_note_identity_and_revisions",
  "0008_user_agent_settings",
  "0009_user_vault_encryption_settings",
  "0010_user_nostr_relay_settings",
  "0011_note_id_default",
] as const;

export function resolveDownMigrationsFolder(): string {
  return path.join(resolveMigrationsFolder(), "down");
}

function splitSqlStatements(raw: string): string[] {
  return raw
    .split(/-->\s*statement-breakpoint\s*/g)
    .map((part) =>
      part
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((part) => part.length > 0);
}

function migrationFileHash(tag: string): string {
  const sqlPath = path.join(resolveMigrationsFolder(), `${tag}.sql`);
  const body = readFileSync(sqlPath, "utf8");
  return createHash("sha256").update(body).digest("hex");
}

type JournalEntry = {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
};

type JournalFile = {
  version: string;
  dialect: string;
  entries: JournalEntry[];
};

function readMigrationJournal(): JournalFile {
  const journalPath = path.join(resolveMigrationsFolder(), "meta", "_journal.json");
  return JSON.parse(readFileSync(journalPath, "utf8")) as JournalFile;
}

/**
 * Drizzle records migrations with `created_at` = journal entry `when`.
 * Matching by current file sha256 breaks when a migration SQL file is edited
 * after it was applied (hash drift).
 */
export function journalCreatedAtForTag(tag: string): number {
  const journal = readMigrationJournal();
  const entry = journal.entries.find((row) => row.tag === tag);
  if (!entry) {
    throw new Error(`Missing journal entry for migration tag: ${tag}`);
  }
  return entry.when;
}

export function readDownMigrationSql(tag: string): string {
  const filePath = path.join(resolveDownMigrationsFolder(), `${tag}.down.sql`);
  if (!existsSync(filePath)) {
    throw new Error(`Missing non-destructive down migration for ${tag}: ${filePath}`);
  }
  return readFileSync(filePath, "utf8");
}

function extractAffectedRowCount(result: unknown): number {
  if (result == null) return 0;
  if (typeof result === "number") return result;
  if (typeof result === "object") {
    const row = result as {
      rowCount?: number;
      count?: number;
      affectedRows?: number;
      changes?: number;
    };
    if (typeof row.rowCount === "number") return row.rowCount;
    if (typeof row.count === "number") return row.count;
    if (typeof row.affectedRows === "number") return row.affectedRows;
    if (typeof row.changes === "number") return row.changes;
    // postgres.js / drizzle may return an array-like with .count
    if (Array.isArray(result)) {
      const count = (result as unknown as { count?: number }).count;
      if (typeof count === "number") return count;
    }
  }
  return 0;
}

export type RollbackAdditiveOptions = {
  tags?: readonly string[];
  /** When true, throw if a journal row was not removed for a rolled-back tag. */
  requireJournalRemoval?: boolean;
};

/**
 * Apply soft/non-destructive down migrations for post-main additive tags and
 * un-record them from Drizzle's journal table so a later upgrade can re-apply.
 *
 * Never drops user tables/columns; downs only reverse breaking constraints or no-op.
 *
 * Journal rows are matched by `created_at` (= `_journal.json` `when`), not the
 * current migration file hash, so edited SQL (hash drift) still un-records.
 */
export async function rollbackAdditiveDevMigrations(
  database: SqlExecutor,
  options?: RollbackAdditiveOptions,
): Promise<{ rolledBack: string[]; removedCounts: Record<string, number> }> {
  const tags = [...(options?.tags ?? DEV_ADDITIVE_MIGRATION_TAGS)].reverse();
  const rolledBack: string[] = [];
  const removedCounts: Record<string, number> = {};
  const requireJournalRemoval = options?.requireJournalRemoval === true;

  for (const tag of tags) {
    const raw = readDownMigrationSql(tag);
    for (const statement of splitSqlStatements(raw)) {
      await database.execute(sql.raw(statement));
    }

    const createdAt = journalCreatedAtForTag(tag);
    const deleteResult = await database.execute(
      sql`DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${createdAt}`,
    );
    let removed = extractAffectedRowCount(deleteResult);

    // Fallback: also try current file hash (databases that somehow lack created_at match).
    if (removed === 0) {
      const hash = migrationFileHash(tag);
      const hashDelete = await database.execute(
        sql`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`,
      );
      removed = extractAffectedRowCount(hashDelete);
    }

    removedCounts[tag] = removed;
    if (requireJournalRemoval && removed < 1) {
      throw new Error(
        `migration_journal_row_not_removed tag=${tag} created_at=${createdAt}`,
      );
    }

    rolledBack.push(tag);
  }

  return { rolledBack, removedCounts };
}

/** Assert every additive migration has a committed non-destructive down file. */
export function assertDownMigrationsPresent(): string[] {
  const downFolder = resolveDownMigrationsFolder();
  const missing: string[] = [];
  for (const tag of DEV_ADDITIVE_MIGRATION_TAGS) {
    const filePath = path.join(downFolder, `${tag}.down.sql`);
    if (!existsSync(filePath)) missing.push(tag);
  }
  if (missing.length > 0) {
    throw new Error(`Missing down migrations: ${missing.join(", ")}`);
  }
  for (const tag of DEV_ADDITIVE_MIGRATION_TAGS) {
    const statements = splitSqlStatements(readDownMigrationSql(tag));
    for (const statement of statements) {
      const normalized = statement.toLowerCase();
      if (/\bdrop\s+table\b/.test(normalized) || /\bdrop\s+column\b/.test(normalized)) {
        throw new Error(`Destructive down migration forbidden for ${tag}`);
      }
    }
  }
  return readdirSync(downFolder).filter((name) => name.endsWith(".down.sql"));
}
