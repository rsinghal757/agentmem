import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import journal from "./meta/_journal.json";

const nostrMigrationSql = readFileSync(
  join(import.meta.dirname, "0003_nostr_identity.sql"),
  "utf8",
);

describe("drizzle migrations registry", () => {
  test("0003_nostr_identity is registered for file-based migrate()", () => {
    const tags = journal.entries.map((entry) => entry.tag);
    expect(tags).toContain("0003_nostr_identity");
  });

  test("0003 SQL creates nostr identity tables idempotently", () => {
    expect(nostrMigrationSql).toContain('CREATE TABLE IF NOT EXISTS "nostr_identity_links"');
    expect(nostrMigrationSql).toContain('CREATE TABLE IF NOT EXISTS "nostr_link_challenges"');
    expect(nostrMigrationSql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS/);
  });
});