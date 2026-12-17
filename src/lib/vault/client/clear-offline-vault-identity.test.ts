import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import {
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  clearOfflineVaultIdentityOnSignOut,
  purgeOfflineVaultNotes,
} from "./clear-offline-vault-identity";
import { setClientVaultStorage } from "./local-storage";
import {
  readOfflineVaultUserId,
  rememberVaultUserId,
  setOfflineVaultUserStorageForTests,
  shouldClearRememberedVaultUserOnExplicitSignOut,
} from "./offline-vault-user";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}

describe("offline vault identity lifecycle", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  let storage: IndexedDbVaultStorage;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(ls);
    (globalThis as { window?: unknown }).window = {
      localStorage: ls,
    };
    storage = new IndexedDbVaultStorage(indexedDB, `offline-vault-${randomUUID()}`);
    await storage.clear();
    setClientVaultStorage(storage);
    rememberVaultUserId("user_a");
    await storage.write("user_a", "local-only.md", "precious");
  });

  afterEach(async () => {
    setClientVaultStorage(null);
    (globalThis as { window?: unknown }).window = originalWindow;
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setOfflineVaultUserStorageForTests(null);
  });

  function applyAuthState(explicitSignOutIntent: boolean) {
    if (
      shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: true,
        isSignedIn: false,
        explicitSignOutIntent,
      })
    ) {
      clearOfflineVaultIdentityOnSignOut();
    }
  }

  test("passive signed-out state preserves the remembered id and notes", async () => {
    applyAuthState(false);
    expect(readOfflineVaultUserId()).toBe("user_a");
    expect(await storage.read("user_a", "local-only.md")).toBe("precious");
  });

  test("explicit sign-out clears the id but keeps the notes", async () => {
    applyAuthState(true);
    expect(readOfflineVaultUserId()).toBeNull();
    expect(await storage.read("user_a", "local-only.md")).toBe("precious");
  });

  test("notes are purged only when confirmed", async () => {
    expect(await purgeOfflineVaultNotes({ confirmed: false })).toBe(false);
    expect(await storage.read("user_a", "local-only.md")).toBe("precious");

    expect(await purgeOfflineVaultNotes({ confirmed: true })).toBe(true);
    expect(await storage.read("user_a", "local-only.md")).toBeNull();
  });
});
