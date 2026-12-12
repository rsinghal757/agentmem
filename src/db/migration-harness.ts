import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { resolveMigrationsFolder } from "./migrations-folder";

export type MigrationHarness = {
  db: ReturnType<typeof drizzle>;
  sql: postgres.Sql;
  databaseUrl: string;
  end: () => Promise<void>;
};

/** Open a postgres-js + drizzle client for migration harness tests. */
export function openMigrationHarness(databaseUrl: string): MigrationHarness {
  const client = postgres(databaseUrl, { max: 1 });
  const db = drizzle(client);
  return {
    db,
    sql: client,
    databaseUrl,
    end: async () => {
      await client.end({ timeout: 5 });
    },
  };
}

/** Run the committed Drizzle migration folder against an empty/compatible database. */
export async function applyDrizzleMigrations(
  database: ReturnType<typeof drizzle>,
): Promise<void> {
  await migrate(database, { migrationsFolder: resolveMigrationsFolder() });
}

/** Reset public schema so migrations can run from a clean slate. */
export async function resetPublicSchema(
  database: ReturnType<typeof drizzle>,
): Promise<void> {
  await database.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await database.execute(sql`CREATE SCHEMA public`);
  await database.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
}

/**
 * origin/main writer shape: insert vault note columns that main's DatabaseVaultStorage writes
 * (no note_id / current_revision_id / search columns).
 */
export async function insertMainWriterVaultNote(
  database: ReturnType<typeof drizzle>,
  values: { userId: string; path: string; content: string; title?: string },
): Promise<void> {
  await database.execute(sql`
    INSERT INTO vault_notes (user_id, path, content, title, created_at, updated_at)
    VALUES (
      ${values.userId},
      ${values.path},
      ${values.content},
      ${values.title ?? null},
      now(),
      now()
    )
  `);
}
