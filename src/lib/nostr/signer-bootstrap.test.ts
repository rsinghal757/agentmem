import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { LocalKeyNostrSigner } from "./signers/local-key-signer";
import {
  ensurePersistedNostrSignerLoaded,
  getNostrSigner,
  setNostrSigner,
} from "./signer";

function createMemoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("ensurePersistedNostrSignerLoaded", () => {
  let previousLocalStorage: Storage | undefined;

  beforeEach(() => {
    setNostrSigner(null);
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = createMemoryDriver() as unknown as Storage;
  });

  afterEach(() => {
    if (previousLocalStorage !== undefined) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("hydrates active signer from localStorage when unset", async () => {
    const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver: globalThis.localStorage,
    });
    await signer.awaitPersistence();
    expect(getNostrSigner()).toBeNull();
    expect(await ensurePersistedNostrSignerLoaded()).toBe(true);
    expect(getNostrSigner()?.kind).toBe("local-key");
    const again = await ensurePersistedNostrSignerLoaded();
    expect(again).toBe(true);
    expect(await ensurePersistedNostrSignerLoaded()).toBe(true);
  });

  test("does not replace an already-active signer", async () => {
    const manual = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver: globalThis.localStorage,
    });
    setNostrSigner(manual);
    expect(await ensurePersistedNostrSignerLoaded()).toBe(true);
    expect(getNostrSigner()).toBe(manual);
  });
});