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
  const originalLocalStorage = globalThis.localStorage;
  let storage: IndexedDbVaultStorage;
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    // clearAccountScope migrates via account-scope storage; offline-vault-user
    // reads the test override or window.localStorage. Install one full driver
    // so suite order cannot leave a partial stub without removeItem.
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: ls,
    });
    (globalThis as { window?: unknown }).window = { localStorage: ls };
    await resetAccountScopeForTests();

    storage = new IndexedDbVaultStorage(indexedDB, `offline-vault-${randomUUID()}`);
    await storage.clear();
    setClientVaultStorage(storage);
    rememberVaultUserId("user_a");
    await storage.write("user_a", "local-only.md", "precious");
  });

  afterEach(async () => {
    setClientVaultStorage(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setOfflineVaultUserStorageForTests(null);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: originalLocalStorage,
    });
    (globalThis as { window?: unknown }).window = originalWindow;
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
