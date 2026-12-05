import { sql, type SQL } from "drizzle-orm";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Idempotent additive DDL for PR 09 relay settings (migration 0009). */
export async function ensureUserNostrRelaySettingsTable(
  database: SqlExecutor,
): Promise<void> {
  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS "user_nostr_relay_settings" (
      "user_id" text PRIMARY KEY NOT NULL,
      "relay_urls" text DEFAULT '[]' NOT NULL,
      "sync_enabled" boolean DEFAULT false NOT NULL,
      "updated_at" timestamp DEFAULT now()
    );
  `);
}