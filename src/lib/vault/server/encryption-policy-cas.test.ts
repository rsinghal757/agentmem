/**
 * Wave 3 verification: EncryptionPolicyVaultStorage must expose atomic CAS
 * so hosted PUT / agent writes do not fall back to non-atomic read-then-write.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { VaultRevisionConflictError } from "@/lib/vault/errors";
import {
  hasAtomicExpectedRevisionMutation,
  writeNoteWithExpectedRevision,
} from "@/lib/vault/expected-revision-mutation";
import {
  MemoryVaultEncryptionSettingsStorage,
  setVaultEncryptionSettingsStorage,
} from "@/lib/vault/encryption-settings-storage";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptionPolicyVaultStorage } from "./encryption-policy-storage";

const NOTE = `---
title: CAS
tags: []
type: fleeting
created: 2026-01-01
updated: 2026-01-01
---

base
`;

describe("EncryptionPolicyVaultStorage atomic CAS delegation", () => {
  const userId = "policy-cas-user";
  let inner: InMemoryVaultStorage;
  let policy: EncryptionPolicyVaultStorage;

  beforeEach(() => {
    inner = new InMemoryVaultStorage();
    setVaultEncryptionSettingsStorage(new MemoryVaultEncryptionSettingsStorage());
    policy = new EncryptionPolicyVaultStorage(inner, userId);
  });

  test("hasAtomicExpectedRevisionMutation is true through the policy wrapper", () => {
    expect(hasAtomicExpectedRevisionMutation(inner)).toBe(true);
    expect(hasAtomicExpectedRevisionMutation(policy)).toBe(true);
    expect(typeof policy.writeWithExpectedRevision).toBe("function");
    expect(typeof policy.deleteWithExpectedRevision).toBe("function");
  });

  test("writeNoteWithExpectedRevision invokes atomic CAS (not non-atomic write fallback)", async () => {
    await policy.write(userId, "race.md", NOTE);
    const head = await policy.getNoteHead(userId, "race.md");
    const baseRev = head?.currentRevisionId ?? null;
    expect(baseRev).toBeTruthy();

    let casCalls = 0;
    const original = inner.writeWithExpectedRevision.bind(inner);
    inner.writeWithExpectedRevision = async (...args) => {
      casCalls += 1;
      return original(...args);
    };

    let plainWrites = 0;
    const originalWrite = inner.write.bind(inner);
    inner.write = async (...args) => {
      plainWrites += 1;
      return originalWrite(...args);
    };

    await writeNoteWithExpectedRevision(
      policy,
      userId,
      "race.md",
      NOTE.replace("base", "edit-a"),
      baseRev,
    );

    expect(casCalls).toBe(1);
    // CAS path should not use the non-atomic write fallback for the mutation itself.
    // (plain write may still run during seed above only)
    expect(plainWrites).toBe(0);
    expect(await policy.read(userId, "race.md")).toContain("edit-a");
  });

  test("concurrent stale revision is rejected with conflict", async () => {
    await policy.write(userId, "race.md", NOTE);
    const head = await policy.getNoteHead(userId, "race.md");
    const baseRev = head!.currentRevisionId!;

    await writeNoteWithExpectedRevision(
      policy,
      userId,
      "race.md",
      NOTE.replace("base", "winner"),
      baseRev,
    );

    await expect(
      writeNoteWithExpectedRevision(
        policy,
        userId,
        "race.md",
        NOTE.replace("base", "stale-loser"),
        baseRev,
      ),
    ).rejects.toBeInstanceOf(VaultRevisionConflictError);

    expect(await policy.read(userId, "race.md")).toContain("winner");
  });

  test("parallel CAS from same base revision leaves exactly one winner", async () => {
    await policy.write(userId, "race.md", NOTE);
    const head = await policy.getNoteHead(userId, "race.md");
    const baseRev = head!.currentRevisionId!;

    const results = await Promise.allSettled([
      writeNoteWithExpectedRevision(
        policy,
        userId,
        "race.md",
        NOTE.replace("base", "A"),
        baseRev,
      ),
      writeNoteWithExpectedRevision(
        policy,
        userId,
        "race.md",
        NOTE.replace("base", "B"),
        baseRev,
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(rejected[0]?.status === "rejected" && rejected[0].reason).toBeInstanceOf(
      VaultRevisionConflictError,
    );

    const live = await policy.read(userId, "race.md");
    expect(live === NOTE.replace("base", "A") || live === NOTE.replace("base", "B")).toBe(
      true,
    );
  });
});
