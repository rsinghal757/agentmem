import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveMigrationsFolder } from "./migrations-folder";
import { ensureNostrIdentityTables } from "./nostr-identity-tables";
import { ensureUserVaultEncryptionSettingsTable } from "./user-vault-encryption-settings-table";
import { ensureVaultNoteIdentityAndRevisionsTables } from "./vault-note-identity-tables";
import { ensureUserAgentSettingsTable } from "./user-agent-settings-table";
import { ensureUserNostrRelaySettingsTable } from "./user-nostr-relay-settings-table";

describe("drizzle migrations registry", () => {
  const migrationsFolder = resolveMigrationsFolder();

  function readJournal() {
    const journalPath = path.join(migrationsFolder, "meta", "_journal.json");
    return JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string; idx: number }[];
    };
  }

  test("journal registers user_inference_settings as migration 0003", () => {
    const journal = readJournal();
    expect(
      journal.entries.some((entry) => entry.tag === "0003_user_inference_settings"),
    ).toBe(true);
  });

  test("journal registers agent settings as migration 0008 after dev chain", () => {
    const journal = readJournal();
    const agentEntry = journal.entries.find(
      (entry) => entry.tag === "0008_user_agent_settings",
    );
    expect(agentEntry).toBeDefined();
    expect(agentEntry?.idx).toBe(7);
    expect(
      journal.entries.map((entry) => entry.idx),
    ).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const noteEntry = journal.entries.find(
      (entry) => entry.tag === "0006_note_identity_and_revisions",
    );
    expect(noteEntry?.idx).toBe(6);
    expect(noteEntry!.idx).toBeLessThan(agentEntry!.idx);
  });

  test("journal registers nostr identity tables as migration 0004", () => {
    const journal = readJournal();
    const nostrEntry = journal.entries.find((entry) => entry.tag === "0004_nostr_identity");
    expect(nostrEntry).toBeDefined();
    expect(nostrEntry?.idx).toBe(4);
  });

  test("journal registers note identity migration as 0006 (after 0005 slot for PR 15 search index)", () => {
    const journal = readJournal();
    const noteEntry = journal.entries.find(
      (entry) => entry.tag === "0006_note_identity_and_revisions",
    );
    expect(noteEntry).toBeDefined();
    expect(noteEntry?.idx).toBe(6);
    const searchEntry = journal.entries.find((entry) => entry.tag === "0005_vault_search_index");
    expect(searchEntry?.idx).toBe(5);
  });

  test("0006 SQL backfills note_id and creates revision table without drops", () => {
    const sqlPath = path.join(
      migrationsFolder,
      "0006_note_identity_and_revisions.sql",
    );
    const sql = readFileSync(sqlPath, "utf8");
    expect(sql).toContain("vault_note_revisions");
    expect(sql).toContain("note_id");
    expect(sql).toContain("vault_note_revisions_note_parent_unique");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("0003 SQL is idempotent CREATE TABLE IF NOT EXISTS", () => {
    const sql = readFileSync(
      path.join(migrationsFolder, "0003_user_inference_settings.sql"),
      "utf8",
    );
    expect(sql).toContain("user_inference_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("journal registers vault encryption settings as migration 0009 after agent settings", () => {
    const journal = readJournal();
    const encryptionEntry = journal.entries.find(
      (entry) => entry.tag === "0009_user_vault_encryption_settings",
    );
    expect(encryptionEntry).toBeDefined();
    expect(encryptionEntry?.idx).toBe(8);
    const agentEntry = journal.entries.find(
      (entry) => entry.tag === "0008_user_agent_settings",
    );
    expect(agentEntry?.idx).toBeLessThan(encryptionEntry!.idx);
  });

  test("0004 SQL creates nostr tables idempotently", () => {
    const sql = readFileSync(path.join(migrationsFolder, "0004_nostr_identity.sql"), "utf8");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_identity_links"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_link_challenges"');
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("journal registers vault search index as migration 0005", () => {
    const journal = readJournal();
    const searchEntry = journal.entries.find((entry) => entry.tag === "0005_vault_search_index");
    expect(searchEntry).toBeDefined();
    expect(searchEntry?.idx).toBe(5);
  });

  test("0005 vault search index SQL is additive and idempotent", () => {
    const sql = readFileSync(path.join(migrationsFolder, "0005_vault_search_index.sql"), "utf8");
    expect(sql).toContain("search_body");
    expect(sql).toContain("embedding_json");
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("0009 SQL is idempotent CREATE TABLE IF NOT EXISTS", () => {
    const sql = readFileSync(
      path.join(migrationsFolder, "0009_user_vault_encryption_settings.sql"),
      "utf8",
    );
    expect(sql).toContain("user_vault_encryption_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("ensureUserVaultEncryptionSettingsTable matches migration 0009", async () => {
    let executeCalls = 0;
    await ensureUserVaultEncryptionSettingsTable({
      execute: async () => {
        executeCalls += 1;
      },
    });
    expect(executeCalls).toBe(1);
  });
  test("ensureVaultNoteIdentityAndRevisionsTables mirrors migration 0006 idempotently", async () => {
    let executeCount = 0;
    await ensureVaultNoteIdentityAndRevisionsTables({
      execute: async () => {
        executeCount += 1;
      },
    });
    expect(executeCount).toBe(12);
  });

  test("ensureUserAgentSettingsTable mirrors migration 0008 idempotently", async () => {
    let executeCalls = 0;
    await ensureUserAgentSettingsTable({
      execute: async () => {
        executeCalls += 1;
      },
    });
    expect(executeCalls).toBe(1);
  });

  test("ensureNostrIdentityTables runs post-migrate DDL for links and challenges", async () => {
    let executeCalls = 0;
    await ensureNostrIdentityTables({
      execute: async () => {
        executeCalls += 1;
      },
    });
    expect(executeCalls).toBe(3);
  });
  test("migrations folder resolves beside db module", () => {
    expect(resolveMigrationsFolder()).toEndWith(
      `${path.sep}src${path.sep}db${path.sep}migrations`,
    );
  });

  test("0010 SQL is idempotent CREATE TABLE IF NOT EXISTS", () => {
    const sql = readFileSync(
      path.join(migrationsFolder, "0010_user_nostr_relay_settings.sql"),
      "utf8",
    );
    expect(sql).toContain("user_nostr_relay_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("journal registers relay settings as migration 0010 after encryption", () => {
    const journalPath = path.join(migrationsFolder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const relay = journal.entries.find((e) => e.tag === "0010_user_nostr_relay_settings");
    const encryption = journal.entries.find((e) => e.tag === "0009_user_vault_encryption_settings");
    expect(relay?.idx).toBe(9);
    expect(encryption?.idx).toBeLessThan(relay!.idx);
  });

  test("ensureUserNostrRelaySettingsTable matches migration 0010", async () => {
    let executeCalls = 0;
    await ensureUserNostrRelaySettingsTable({
      execute: async () => {
        executeCalls += 1;
      },
    });
    expect(executeCalls).toBe(1);
  });

  test("journal registers note_id default as migration 0011 after relay settings", () => {
    const journal = readJournal();
    const noteDefault = journal.entries.find((e) => e.tag === "0011_note_id_default");
    const relay = journal.entries.find((e) => e.tag === "0010_user_nostr_relay_settings");
    expect(noteDefault?.idx).toBe(10);
    expect(relay?.idx).toBeLessThan(noteDefault!.idx);
  });

  test("0001 SQL is fresh-DB safe (qualified CTE columns, IF NOT EXISTS indexes)", () => {
    const sqlText = readFileSync(
      path.join(migrationsFolder, "0001_threaded_history_and_vault_upsert.sql"),
      "utf8",
    );
    expect(sqlText).toContain("CREATE INDEX IF NOT EXISTS");
    expect(sqlText).toContain("FROM vault_notes v");
    expect(sqlText).toContain("FROM normalized n");
  });

  test("0006 SQL sets note_id DEFAULT before NOT NULL for main-writer compatibility", () => {
    const sqlText = readFileSync(
      path.join(migrationsFolder, "0006_note_identity_and_revisions.sql"),
      "utf8",
    );
    const defaultIdx = sqlText.indexOf('ALTER COLUMN "note_id" SET DEFAULT');
    const notNullIdx = sqlText.indexOf('ALTER COLUMN "note_id" SET NOT NULL');
    expect(defaultIdx).toBeGreaterThan(-1);
    expect(notNullIdx).toBeGreaterThan(defaultIdx);
  });
});
