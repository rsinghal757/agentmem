import { describe, expect, test } from "bun:test";
import {
  acquireVaultNoteAdvisoryLock,
  acquireVaultPathAdvisoryLock,
} from "./vault-postgres-locks";

describe("vault-postgres-locks", () => {
  test("issues one execute per advisory lock acquisition", async () => {
    let executeCount = 0;
    const tx = {
      execute: async () => {
        executeCount += 1;
      },
    };

    await acquireVaultNoteAdvisoryLock(tx, "user_a", "note-1");
    await acquireVaultPathAdvisoryLock(tx, "user_a", "notes/x.md");

    expect(executeCount).toBe(2);
  });
});