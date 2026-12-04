import { sql, type SQL } from "drizzle-orm";

type SqlExecutor = {
  execute: (query: string | SQL) => Promise<unknown>;
};

/** Idempotent additive DDL for PR 07 Nostr linking (also in migration 0004). */
export async function ensureNostrIdentityTables(database: SqlExecutor): Promise<void> {
  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS nostr_identity_links (
      clerk_user_id text PRIMARY KEY NOT NULL,
      pubkey_hex text NOT NULL,
      linked_at timestamp DEFAULT now()
    );
  `);

  await database.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS nostr_identity_links_pubkey_unique
    ON nostr_identity_links (pubkey_hex);
  `);

  await database.execute(sql`
    CREATE TABLE IF NOT EXISTS nostr_link_challenges (
      nonce text PRIMARY KEY NOT NULL,
      clerk_user_id text NOT NULL,
      issued_at timestamp DEFAULT now() NOT NULL,
      expires_at timestamp NOT NULL,
      consumed_at timestamp
    );
  `);
}