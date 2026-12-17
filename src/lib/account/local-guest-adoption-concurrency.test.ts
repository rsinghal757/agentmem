/**
 * P0 concurrency: plaintext guest → plaintext destination adoption must use
 * atomic create-only imports (production path: adoptLocalGuestVaultOnSignIn).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { adoptLocalGuestVaultOnSignIn } from "@/lib/account/local-guest-identity";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("P0 plaintext guest adoption concurrency", () => {
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    await resetAccountScopeForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
  });

  afterEach(async () => {
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("destination creation between existence check and plaintext import is a conflict (no overwrite)", async () => {
    const guestId = "local-guest:plain-race";
    const clerkId = "user_clerk_plain_race";
    const GUEST = "guest-plaintext-must-not-clobber";
    const CONCURRENT = "concurrent-destination-plaintext-winner";

    await inner.write(guestId, "race.md", GUEST);

    // Simulate TOCTOU on the production plaintext adoption path:
    // after a null existence read, a concurrent writer creates the note, then
    // ordinary write would overwrite. Create-only must leave CONCURRENT intact.
    const racingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "race.md") {
              const existing = await target.read(userId, path);
              if (existing == null) {
                await target.write(userId, path, CONCURRENT);
              }
            }
            return target.write(userId, path, content);
          };
        }
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "race.md") {
              const existing = await target.read(userId, path);
              if (existing == null) {
                await target.write(userId, path, CONCURRENT);
              }
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    const result = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: racingStorage as unknown as typeof inner,
      baseStorage: ls,
    });

    expect(result.notesImported).toBe(0);
    expect(result.notesConflicted).toBe(1);
    expect(await inner.read(clerkId, "race.md")).toBe(CONCURRENT);
    expect(await inner.read(guestId, "race.md")).toBe(GUEST);
  });

  test("identical destination content is skipped; differing content is conflicted", async () => {
    const guestId = "local-guest:plain-skip-conflict";
    const clerkId = "user_clerk_plain_skip";

    await inner.write(guestId, "same.md", "same-body");
    await inner.write(guestId, "diff.md", "guest-diff");
    await inner.write(guestId, "only-guest.md", "guest-only");
    await inner.write(clerkId, "same.md", "same-body");
    await inner.write(clerkId, "diff.md", "clerk-diff");

    const result = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });

    expect(result.notesImported).toBe(1);
    expect(result.notesSkipped).toBe(1);
    expect(result.notesConflicted).toBe(1);
    expect(await inner.read(clerkId, "same.md")).toBe("same-body");
    expect(await inner.read(clerkId, "diff.md")).toBe("clerk-diff");
    expect(await inner.read(clerkId, "only-guest.md")).toBe("guest-only");
    expect(await inner.read(guestId, "only-guest.md")).toBe("guest-only");
  });
});
