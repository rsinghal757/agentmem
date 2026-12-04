import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveMigrationsFolder } from "./migrations-folder";
import { ensureNostrIdentityTables } from "./nostr-identity-tables";
import { ensureUserVaultEncryptionSettingsTable } from "./user-vault-encryption-settings-table";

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

  test("journal registers nostr identity tables as migration 0004", () => {
    const journal = readJournal();
    const nostrEntry = journal.entries.find((entry) => entry.tag === "0004_nostr_identity");
    expect(nostrEntry).toBeDefined();
    expect(nostrEntry?.idx).toBe(4);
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

  test("journal registers vault encryption settings as migration 0007", () => {
    const journal = readJournal();
    expect(
      journal.entries.some((entry) => entry.tag === "0007_user_vault_encryption_settings"),
    ).toBe(true);
  });

  test("0004 SQL creates nostr tables idempotently", () => {
    const sql = readFileSync(path.join(migrationsFolder, "0004_nostr_identity.sql"), "utf8");
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_identity_links"');
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "nostr_link_challenges"');
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("0007 SQL is idempotent CREATE TABLE IF NOT EXISTS", () => {
    const sql = readFileSync(
      path.join(migrationsFolder, "0007_user_vault_encryption_settings.sql"),
      "utf8",
    );
    expect(sql).toContain("user_vault_encryption_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("ensureUserVaultEncryptionSettingsTable matches migration 0007", async () => {
    let executeCalls = 0;
    await ensureUserVaultEncryptionSettingsTable({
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