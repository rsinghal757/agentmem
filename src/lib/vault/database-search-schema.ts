import { sql } from "drizzle-orm";
import type { getDb } from "@/db";

type DrizzleDb = NonNullable<Awaited<ReturnType<typeof getDb>>>;

/** Mirrors migration 0005 when Drizzle file migrations cannot run. */
export async function ensureVaultNotesSearchIndexSchema(database: DrizzleDb): Promise<void> {
  await database.execute(sql`
    ALTER TABLE vault_notes
    ADD COLUMN IF NOT EXISTS search_body text;
  `);

  await database.execute(sql`
    ALTER TABLE vault_notes
    ADD COLUMN IF NOT EXISTS embedding_json text;
  `);

  await database.execute(sql`
    CREATE INDEX IF NOT EXISTS vault_notes_user_updated_search_idx
    ON vault_notes (user_id, updated_at);
  `);
}