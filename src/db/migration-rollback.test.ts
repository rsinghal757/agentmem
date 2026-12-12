/**
 * Wave2 #85: rollback must match drizzle.__drizzle_migrations by journal `when`
 * (created_at), not the current file sha256 — edited migration SQL must still
 * un-record legacy applied rows.
 */
import { describe, expect, test } from "bun:test";
import { type SQL } from "drizzle-orm";
import {
  DEV_ADDITIVE_MIGRATION_TAGS,
  journalCreatedAtForTag,
  rollbackAdditiveDevMigrations,
} from "./migration-rollback";

type MockRow = { id: number; hash: string; created_at: number };

function collectSqlValues(query: string | SQL): unknown[] {
  if (typeof query === "string") return [];
  const values: unknown[] = [];
  const record = query as SQL & { queryChunks?: unknown[] };
  for (const chunk of record.queryChunks ?? []) {
    if (typeof chunk === "number" || typeof chunk === "string" || typeof chunk === "bigint") {
      values.push(typeof chunk === "bigint" ? Number(chunk) : chunk);
      continue;
    }
    if (chunk && typeof chunk === "object" && "value" in chunk) {
      const value = (chunk as { value: unknown }).value;
      if (typeof value === "number" || typeof value === "string") {
        values.push(value);
      } else if (typeof value === "bigint") {
        values.push(Number(value));
      } else if (Array.isArray(value)) {
        // StringQuery chunks hold SQL text — skip.
      } else if (value != null) {
        values.push(value);
      }
    }
  }
  return values;
}

function createMockDrizzleJournal(seed: MockRow[]) {
  const rows = [...seed];

  return {
    rows,
    database: {
      async execute(query: string | SQL): Promise<unknown> {
        const text = typeof query === "string" ? query : JSON.stringify(query);
        // Soft down statements are no-ops in this unit mock.
        if (!/__drizzle_migrations/i.test(text) && !text.includes("__drizzle_migrations")) {
          return { rowCount: 0 };
        }

        const values = collectSqlValues(query);
        const createdAt = values.find((v): v is number => typeof v === "number");
        const hash = values.find(
          (v): v is string =>
            typeof v === "string" &&
            (v.startsWith("legacy-") || /^[a-f0-9]{32,}$/i.test(v)),
        );

        let affected = 0;
        if (createdAt != null) {
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (rows[i]!.created_at === createdAt) {
              rows.splice(i, 1);
              affected += 1;
            }
          }
          return { rowCount: affected };
        }

        if (hash != null) {
          for (let i = rows.length - 1; i >= 0; i -= 1) {
            if (rows[i]!.hash === hash) {
              rows.splice(i, 1);
              affected += 1;
            }
          }
          return { rowCount: affected };
        }

        return { rowCount: 0 };
      },
    },
  };
}

describe("migration rollback hash drift (Wave2 #85)", () => {
  test("journalCreatedAtForTag returns _journal.json when for additive tags", () => {
    const when = journalCreatedAtForTag("0006_note_identity_and_revisions");
    expect(when).toBe(1773274068548);
    for (const tag of DEV_ADDITIVE_MIGRATION_TAGS) {
      expect(journalCreatedAtForTag(tag)).toBeGreaterThan(0);
    }
  });

  test("REPRO/regression: drifted/legacy hash for 0006 still removes journal row by created_at", async () => {
    const createdAt = journalCreatedAtForTag("0006_note_identity_and_revisions");
    const mock = createMockDrizzleJournal([
      {
        id: 1,
        hash: "legacy-old-0006-hash-that-no-longer-matches-file",
        created_at: createdAt,
      },
      {
        id: 2,
        hash: "unrelated-other-migration",
        created_at: journalCreatedAtForTag("0005_vault_search_index"),
      },
    ]);

    const { rolledBack, removedCounts } = await rollbackAdditiveDevMigrations(mock.database, {
      tags: ["0006_note_identity_and_revisions"],
    });

    expect(rolledBack).toEqual(["0006_note_identity_and_revisions"]);
    expect(removedCounts["0006_note_identity_and_revisions"]).toBe(1);
    expect(mock.rows.some((row) => row.created_at === createdAt)).toBe(false);
    expect(mock.rows).toHaveLength(1);
  });

  test("rollback reports when no journal row was removed", async () => {
    const mock = createMockDrizzleJournal([]);
    await expect(
      rollbackAdditiveDevMigrations(mock.database, {
        tags: ["0006_note_identity_and_revisions"],
        requireJournalRemoval: true,
      }),
    ).rejects.toThrow(/migration_journal_row_not_removed/);
  });
});
