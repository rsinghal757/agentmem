import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearRememberedVaultUserId,
  LAST_VAULT_USER_ID_KEY,
  readOfflineVaultUserId,
  rememberVaultUserId,
  shouldClearRememberedVaultUserOnAuthState,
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

describe("shouldClearRememberedVaultUserOnAuthState", () => {
  test("clears when signed out, loaded, and online", () => {
    expect(
      shouldClearRememberedVaultUserOnAuthState({
        isAuthLoaded: true,
        isSignedIn: false,
        isOnline: true,
      }),
    ).toBe(true);
  });

  test("preserves while auth is loading", () => {
    expect(
      shouldClearRememberedVaultUserOnAuthState({
        isAuthLoaded: false,
        isSignedIn: false,
        isOnline: true,
      }),
    ).toBe(false);
  });

  test("preserves while offline even if signed out", () => {
    expect(
      shouldClearRememberedVaultUserOnAuthState({
        isAuthLoaded: true,
        isSignedIn: false,
        isOnline: false,
      }),
    ).toBe(false);
  });

  test("does not clear while signed in", () => {
    expect(
      shouldClearRememberedVaultUserOnAuthState({
        isAuthLoaded: true,
        isSignedIn: true,
        isOnline: true,
      }),
    ).toBe(false);
  });
});