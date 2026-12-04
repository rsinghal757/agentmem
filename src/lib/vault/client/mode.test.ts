import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import {
  readVaultPersistenceMode,
  writeVaultPersistenceMode,
  VAULT_PERSISTENCE_MODE_KEY,
  vaultModeLabel,
} from "./mode";

describe("vault persistence mode", () => {
  const originalLocalStorage = globalThis.localStorage;
  const originalFlag = process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT;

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
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "true";
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: originalLocalStorage,
    });
    if (originalFlag === undefined) {
      delete process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT;
    } else {
      process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = originalFlag;
    }
  });

  test("defaults to hosted when unset", () => {
    expect(readVaultPersistenceMode()).toBe("hosted");
  });

  test("forces hosted when feature flag is off even if localStorage is local", () => {
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "";
    globalThis.localStorage.setItem(VAULT_PERSISTENCE_MODE_KEY, "local");
    expect(readVaultPersistenceMode()).toBe("hosted");
  });

  test("persists local mode when flag is on", () => {
    writeVaultPersistenceMode("local");
    expect(globalThis.localStorage.getItem(VAULT_PERSISTENCE_MODE_KEY)).toBe("local");
    expect(readVaultPersistenceMode()).toBe("local");
  });

  test("ignores invalid stored values", () => {
    globalThis.localStorage.setItem(VAULT_PERSISTENCE_MODE_KEY, "sqlite");
    expect(readVaultPersistenceMode()).toBe("hosted");
  });

  test("vaultModeLabel reflects mode", () => {
    expect(vaultModeLabel("hosted")).toBe("Hosted vault");
    expect(vaultModeLabel("local")).toBe("Local vault");
  });

});