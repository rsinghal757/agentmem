import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveMigrationsFolder } from "./migrations-folder";
import { ensureNostrIdentityTables } from "./nostr-identity-tables";
import { ensureVaultNoteIdentityAndRevisionsTables } from "./vault-note-identity-tables";
import { ensureUserAgentSettingsTable } from "./user-agent-settings-table";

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

  test("journal registers agent settings as migration 0008 after 0006", () => {
    const journal = readJournal();
    const agentEntry = journal.entries.find(
      (entry) => entry.tag === "0008_user_agent_settings",
    );
    expect(agentEntry).toBeDefined();
    expect(agentEntry?.idx).toBe(6);
    const noteEntry = journal.entries.find(
      (entry) => entry.tag === "0006_note_identity_and_revisions",
    );
    expect(noteEntry?.idx).toBeLessThan(agentEntry!.idx);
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
    expect(noteEntry?.idx).toBe(5);
    expect(
      journal.entries.some((entry) => entry.tag === "0005_vault_search_index"),
    ).toBe(false);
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

  test("0004 SQL creates nostr tables idempotently", () => {
    const sql = readFileSync(path.join(migrationsFolder, "0004_nostr_identity.sql"), "utf8");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_identity_links"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_link_challenges"');
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("ensureVaultNoteIdentityAndRevisionsTables mirrors migration 0006 idempotently", async () => {
    let executeCount = 0;
    await ensureVaultNoteIdentityAndRevisionsTables({
      execute: async () => {
        executeCount += 1;
      },
    });
    expect(executeCount).toBe(11);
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
});