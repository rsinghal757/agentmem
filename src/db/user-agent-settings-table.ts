import { sql, type SQL } from "drizzle-orm";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Idempotent additive DDL for PR 14 agent permissions (migration 0008). */
export async function ensureUserAgentSettingsTable(database: SqlExecutor): Promise<void> {
  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS user_agent_settings (
      user_id text PRIMARY KEY NOT NULL,
      policy_json text NOT NULL DEFAULT '{}',
      context_disclosure_json text NOT NULL DEFAULT '{}',
      updated_at timestamp DEFAULT now()
    );
  `);
}