import { describe, expect, test } from "bun:test";
import {
  acquireVaultMutationAdvisoryLocks,
  acquireVaultNoteAdvisoryLock,
  acquireVaultPathAdvisoryLock,
  planVaultAdvisoryLockKeys,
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

  test("acquireVaultMutationAdvisoryLocks issues one execute per planned key", async () => {
    let executeCount = 0;
    const tx = {
      execute: async () => {
        executeCount += 1;
      },
    };

    const keys = { paths: ["b.md", "a.md"], noteIds: ["n2", "n1"] };
    await acquireVaultMutationAdvisoryLocks(tx, "user_x", keys);

    expect(executeCount).toBe(planVaultAdvisoryLockKeys("user_x", keys).length);
  });
});