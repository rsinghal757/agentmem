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

export function readDownMigrationSql(tag: string): string {
  const filePath = path.join(resolveDownMigrationsFolder(), `${tag}.down.sql`);
  if (!existsSync(filePath)) {
    throw new Error(`Missing non-destructive down migration for ${tag}: ${filePath}`);
  }
  return readFileSync(filePath, "utf8");
}

/**
 * Apply soft/non-destructive down migrations for post-main additive tags and
 * un-record them from Drizzle's journal table so a later upgrade can re-apply.
 *
 * Never drops user tables/columns; downs only reverse breaking constraints or no-op.
 */
export async function rollbackAdditiveDevMigrations(
  database: SqlExecutor,
  options?: { tags?: readonly string[] },
): Promise<{ rolledBack: string[] }> {
  const tags = [...(options?.tags ?? DEV_ADDITIVE_MIGRATION_TAGS)].reverse();
  const rolledBack: string[] = [];

  for (const tag of tags) {
    const raw = readDownMigrationSql(tag);
    for (const statement of splitSqlStatements(raw)) {
      await database.execute(sql.raw(statement));
    }

    const hash = migrationFileHash(tag);
    await database.execute(
      sql`DELETE FROM drizzle.__drizzle_migrations WHERE hash = ${hash}`,
    );
    rolledBack.push(tag);
  }

  return { rolledBack };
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
