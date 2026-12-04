import { sql, type SQL } from "drizzle-orm";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Idempotent additive DDL for PR 12 inference preferences (also in migration 0003). */
export async function ensureUserInferenceSettingsTable(database: SqlExecutor): Promise<void> {
  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS user_inference_settings (
      user_id text PRIMARY KEY NOT NULL,
      provider_id text DEFAULT 'openrouter' NOT NULL,
      model_id text NOT NULL,
      provider_consents text DEFAULT '{}' NOT NULL,
      updated_at timestamp DEFAULT now()
    );
  `);
}