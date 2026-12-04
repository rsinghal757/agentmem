import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ensureVaultNotesSearchIndexSchema } from "./database-search-schema";

const MIGRATION_0005 = readFileSync(
  path.join(process.cwd(), "src/db/migrations/0005_vault_search_index.sql"),
  "utf8",
);

describe("vault search index schema bootstrap", () => {
  test("mirrors every additive 0005 migration statement", () => {
    const source = readFileSync(
      path.join(process.cwd(), "src/lib/vault/database-search-schema.ts"),
      "utf8",
    );

    expect(MIGRATION_0005).toContain("search_body");
    expect(MIGRATION_0005).toContain("embedding_json");
    expect(MIGRATION_0005).toContain("vault_notes_user_updated_search_idx");

    expect(source).toContain("search_body");
    expect(source).toContain("embedding_json");
    expect(source).toContain("vault_notes_user_updated_search_idx");
    expect(source).toContain("IF NOT EXISTS");
  });

});