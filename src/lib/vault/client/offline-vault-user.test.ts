import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearRememberedVaultUserId,
  LAST_VAULT_USER_ID_KEY,
  readOfflineVaultUserId,
  rememberVaultUserId,
  clearExplicitSignOutIntent,
  hasExplicitSignOutIntent,
  markExplicitSignOutIntent,
  shouldClearRememberedVaultUserOnExplicitSignOut,
} from "./offline-vault-user";

describe("offline vault user remember/clear", () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    };
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: mockStorage,
    });
    mockStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalLocalStorage,
    });
  });

  test("remember and read round-trip", () => {
    rememberVaultUserId("user_abc");
    expect(readOfflineVaultUserId()).toBe("user_abc");
  });

  test("clearRememberedVaultUserId removes stored id", () => {
    rememberVaultUserId("user_abc");
    clearRememberedVaultUserId();
    expect(readOfflineVaultUserId()).toBeNull();
    expect(globalThis.localStorage.getItem(LAST_VAULT_USER_ID_KEY)).toBeNull();
  });
});

describe("shouldClearRememberedVaultUserOnExplicitSignOut", () => {
  test("clears only when loaded, signed out, and the user explicitly signed out", () => {
    expect(
      shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: true,
        isSignedIn: false,
        explicitSignOutIntent: true,
      }),
    ).toBe(true);
  });

  test("passive signed-out state (session expiry) preserves identity", () => {
    expect(
      shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: true,
        isSignedIn: false,
        explicitSignOutIntent: false,
      }),
    ).toBe(false);
  });

  test("preserves while auth is loading", () => {
    expect(
      shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: false,
        isSignedIn: false,
        explicitSignOutIntent: true,
      }),
    ).toBe(false);
  });

  test("does not clear while signed in", () => {
    expect(
      shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: true,
        isSignedIn: true,
        explicitSignOutIntent: true,
      }),
    ).toBe(false);
  });
});

describe("explicit sign-out intent flag", () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    (globalThis as { window?: unknown }).window = originalWindow;
  });

  test("mark, read, and clear round-trip via sessionStorage", () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
    expect(hasExplicitSignOutIntent()).toBe(false);
    markExplicitSignOutIntent();
    expect(hasExplicitSignOutIntent()).toBe(true);
    clearExplicitSignOutIntent();
    expect(hasExplicitSignOutIntent()).toBe(false);
  });
});
