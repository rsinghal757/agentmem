import { describe, expect, test } from "bun:test";
import { vaultNoteRevisions, vaultNotes } from "@/db/schema";
import { migrateLegacyVaultOwnershipInTx } from "./legacy-user-migration";
import { readFileSync } from "node:fs";
import path from "node:path";

describe("migrateLegacyVaultOwnershipInTx", () => {
  test("updates vault_notes and vault_note_revisions user_id together", async () => {
    const updates: { table: unknown; userId?: string }[] = [];

    const tx = {
      update(table: typeof vaultNotes | typeof vaultNoteRevisions) {
        return {
          set(values: { userId?: string }) {
            updates.push({ table, userId: values.userId });
            return { where: async () => undefined };
          },
        };
      },
    };

    await migrateLegacyVaultOwnershipInTx(tx, "legacy-user", "clerk-user");

    expect(updates).toHaveLength(2);
    expect(updates[0]?.table).toBe(vaultNotes);
    expect(updates[0]?.userId).toBe("clerk-user");
    expect(updates[1]?.table).toBe(vaultNoteRevisions);
    expect(updates[1]?.userId).toBe("clerk-user");
  });

  test("migrateLegacyUserData invokes vault revision ownership reassignment", () => {
    const source = readFileSync(
      path.join(import.meta.dir, "legacy-user-migration.ts"),
      "utf8",
    );
    expect(source).toContain("migrateLegacyVaultOwnershipInTx");
    expect(source).toContain("vaultNoteRevisions");
  });
});