import { sql, type SQL } from "drizzle-orm";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Idempotent additive DDL for PR 08 encryption policy flag (also in migration 0007). */
export async function ensureUserVaultEncryptionSettingsTable(
  database: SqlExecutor,
): Promise<void> {
  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS "user_vault_encryption_settings" (
      "user_id" text PRIMARY KEY NOT NULL,
      "at_rest_encryption_enabled" boolean DEFAULT false NOT NULL,
      "updated_at" timestamp DEFAULT now()
    );
  `);
}