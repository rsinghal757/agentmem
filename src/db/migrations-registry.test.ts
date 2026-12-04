import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { resolveMigrationsFolder } from "./migrations-folder";

describe("drizzle migrations registry", () => {
  test("journal registers user_inference_settings as migration 0003", () => {
    const journalPath = path.join(resolveMigrationsFolder(), "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { tag: string }[];
    };
    expect(
      journal.entries.some((entry) => entry.tag === "0003_user_inference_settings"),
    ).toBe(true);
  });

  test("0003 SQL is idempotent CREATE TABLE IF NOT EXISTS", () => {
    const sqlPath = path.join(
      resolveMigrationsFolder(),
      "0003_user_inference_settings.sql",
    );
    const sql = readFileSync(sqlPath, "utf8");
    expect(sql).toContain("user_inference_settings");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS");
    expect(sql.toLowerCase()).not.toContain("drop table");
  });

  test("migrations folder resolves beside db module", () => {
    expect(resolveMigrationsFolder()).toEndWith(
      `${path.sep}src${path.sep}db${path.sep}migrations`,
    );
  });
});