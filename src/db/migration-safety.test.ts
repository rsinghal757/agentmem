import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import {
  applyDrizzleMigrations,
  insertMainWriterVaultNote,
  openMigrationHarness,
  resetPublicSchema,
  type MigrationHarness,
} from "./migration-harness";
import {
  assertDownMigrationsPresent,
  DEV_ADDITIVE_MIGRATION_TAGS,
  rollbackAdditiveDevMigrations,
} from "./migration-rollback";
import { resolveMigrationsFolder } from "./migrations-folder";
import { ensureVaultNoteIdentityAndRevisionsTables } from "./vault-note-identity-tables";

const databaseUrl = process.env.DATABASE_URL;

describe("migration SQL contracts (static)", () => {
  const migrationsFolder = resolveMigrationsFolder();

  test("0001 vault path backfill qualifies columns and keeps CTE in-scope per statement", () => {
    const sqlText = readFileSync(
      path.join(migrationsFolder, "0001_threaded_history_and_vault_upsert.sql"),
      "utf8",
    );
    expect(sqlText).toContain("FROM vault_notes v");
    expect(sqlText).toContain("FROM normalized n");
    expect(sqlText).toContain("n.updated_at");
    // UPDATE must redefine the CTE (statement-breakpoint splits destroy prior CTEs).
    const statements = sqlText.split(/-->\s*statement-breakpoint/);
    const pathUpdate = statements.find((chunk) =>
      chunk.includes("UPDATE vault_notes v"),
    );
    expect(pathUpdate).toBeDefined();
    expect(pathUpdate!).toContain("WITH normalized AS");
    expect(sqlText.toLowerCase()).not.toContain("drop table");
  });

  test("0006/0011 keep note_id expand-and-contract safe for main writers", () => {
    const sql0006 = readFileSync(
      path.join(migrationsFolder, "0006_note_identity_and_revisions.sql"),
      "utf8",
    );
    const sql0011 = readFileSync(
      path.join(migrationsFolder, "0011_note_id_default.sql"),
      "utf8",
    );
    expect(sql0006).toContain('ALTER COLUMN "note_id" SET DEFAULT gen_random_uuid()::text');
    expect(sql0011).toContain('ALTER COLUMN "note_id" SET DEFAULT gen_random_uuid()::text');
    expect(sql0006.toLowerCase()).not.toContain("drop table");
    expect(sql0006.toLowerCase()).not.toContain("drop column");
  });

  test("every additive migration has a non-destructive down file", () => {
    const downs = assertDownMigrationsPresent();
    expect(downs.length).toBeGreaterThanOrEqual(DEV_ADDITIVE_MIGRATION_TAGS.length);
  });
});

describe.skipIf(!databaseUrl)("migration safety (live postgres)", () => {
  let harness: MigrationHarness;

  beforeAll(() => {
    harness = openMigrationHarness(databaseUrl!);
  });

  afterAll(async () => {
    await harness?.end();
  });

  test("fresh empty database applies the full Drizzle migration chain", async () => {
    await resetPublicSchema(harness.db);
    await applyDrizzleMigrations(harness.db);

    const tables = await harness.db.execute(sql`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN (
          'vault_notes',
          'vault_note_revisions',
          'chat_threads',
          'chat_messages',
          'user_inference_settings',
          'user_nostr_relay_settings'
        )
      ORDER BY table_name
    `);
    const names = (tables as unknown as { table_name: string }[]).map(
      (row) => row.table_name,
    );
    expect(names).toContain("vault_notes");
    expect(names).toContain("vault_note_revisions");
    expect(names).toContain("chat_messages");

    const noteIdCol = await harness.db.execute(sql`
      SELECT is_nullable, column_default
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'vault_notes'
        AND column_name = 'note_id'
    `);
    const col = (noteIdCol as unknown as { is_nullable: string; column_default: string | null }[])[0];
    expect(col?.is_nullable).toBe("NO");
    expect(col?.column_default ?? "").toContain("gen_random_uuid");
  });

  test("origin/main writer can insert vault_notes after upgraded schema", async () => {
    await resetPublicSchema(harness.db);
    await applyDrizzleMigrations(harness.db);

    await insertMainWriterVaultNote(harness.db, {
      userId: "main-writer",
      path: "from-main.md",
      content: "# From main",
      title: "From main",
    });

    const rows = await harness.db.execute(sql`
      SELECT path, note_id, content
      FROM vault_notes
      WHERE user_id = 'main-writer' AND path = 'from-main.md'
    `);
    const row = (rows as unknown as { path: string; note_id: string; content: string }[])[0];
    expect(row?.path).toBe("from-main.md");
    expect(row?.content).toBe("# From main");
    expect(row?.note_id).toBeTruthy();
  });

  test("ensure helper on main-shaped schema stays main-writer compatible", async () => {
    await resetPublicSchema(harness.db);
    // Bootstrap origin/main vault_notes shape (no note_id).
    await harness.db.execute(sql`
      CREATE TABLE vault_notes (
        id serial PRIMARY KEY NOT NULL,
        user_id text NOT NULL,
        path text NOT NULL,
        content text NOT NULL,
        title text,
        tags text,
        note_type text,
        wikilinks text,
        word_count integer DEFAULT 0,
        created_at timestamp DEFAULT now(),
        updated_at timestamp DEFAULT now()
      );
    `);
    await harness.db.execute(sql`
      CREATE UNIQUE INDEX vault_notes_user_path_unique ON vault_notes (user_id, path);
    `);
    await harness.db.execute(sql`
      INSERT INTO vault_notes (user_id, path, content, title)
      VALUES ('legacy', 'legacy.md', '# Legacy', 'Legacy');
    `);

    await ensureVaultNoteIdentityAndRevisionsTables(harness.db);

    await insertMainWriterVaultNote(harness.db, {
      userId: "legacy",
      path: "post-upgrade.md",
      content: "# Still main",
    });

    const rows = await harness.db.execute(sql`
      SELECT path, note_id FROM vault_notes WHERE user_id = 'legacy' ORDER BY path
    `);
    const list = rows as unknown as { path: string; note_id: string }[];
    expect(list).toHaveLength(2);
    expect(list.every((row) => Boolean(row.note_id))).toBe(true);
  });

  test("upgrade → soft rollback → re-upgrade preserves vault note data", async () => {
    await resetPublicSchema(harness.db);
    await applyDrizzleMigrations(harness.db);

    await insertMainWriterVaultNote(harness.db, {
      userId: "roundtrip",
      path: "keep-me.md",
      content: "# Keep me",
      title: "Keep me",
    });

    const before = await harness.db.execute(sql`
      SELECT id, path, content, note_id
      FROM vault_notes
      WHERE user_id = 'roundtrip' AND path = 'keep-me.md'
    `);
    const beforeRow = (
      before as unknown as { id: number; path: string; content: string; note_id: string }[]
    )[0];
    expect(beforeRow?.content).toBe("# Keep me");

    const { rolledBack } = await rollbackAdditiveDevMigrations(harness.db);
    expect(rolledBack).toEqual([...DEV_ADDITIVE_MIGRATION_TAGS].reverse());

    const mid = await harness.db.execute(sql`
      SELECT path, content, note_id
      FROM vault_notes
      WHERE user_id = 'roundtrip' AND path = 'keep-me.md'
    `);
    const midRow = (mid as unknown as { path: string; content: string; note_id: string }[])[0];
    expect(midRow?.content).toBe("# Keep me");
    expect(midRow?.note_id).toBe(beforeRow.note_id);

    // Soft rollback retains additive tables; re-upgrade must be idempotent.
    await applyDrizzleMigrations(harness.db);

    const after = await harness.db.execute(sql`
      SELECT path, content, note_id
      FROM vault_notes
      WHERE user_id = 'roundtrip' AND path = 'keep-me.md'
    `);
    const afterRow = (after as unknown as { path: string; content: string; note_id: string }[])[0];
    expect(afterRow?.content).toBe("# Keep me");
    expect(afterRow?.note_id).toBe(beforeRow.note_id);

    // Main writer still works after re-upgrade.
    await insertMainWriterVaultNote(harness.db, {
      userId: "roundtrip",
      path: "after-reupgrade.md",
      content: "# After",
    });
  });
});
