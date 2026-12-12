import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
} from "@/lib/account/account-scope";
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

  beforeEach(async () => {
    setNostrSigner(null);
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = createMemoryDriver() as unknown as Storage;
    await resetAccountScopeForTests();
    await bindAccountScope({ userId: "signer-bootstrap-user", rememberedUserId: "signer-bootstrap-user" });
  });

  afterEach(async () => {
    setNostrSigner(null);
    await resetAccountScopeForTests();
    if (previousLocalStorage !== undefined) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("hydrates active signer from account-scoped storage when unset", async () => {
    const driver = getAccountScopedStorageDriver("signer-bootstrap-user")!;
    const signer = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    await signer.awaitPersistence();
    expect(getNostrSigner()).toBeNull();
    expect(await ensurePersistedNostrSignerLoaded("signer-bootstrap-user")).toBe(true);
    expect(getNostrSigner()?.kind).toBe("local-key");
    const again = await ensurePersistedNostrSignerLoaded("signer-bootstrap-user");
    expect(again).toBe(true);
    expect(await ensurePersistedNostrSignerLoaded("signer-bootstrap-user")).toBe(true);
  });

  test("does not replace an already-active signer", async () => {
    const driver = getAccountScopedStorageDriver("signer-bootstrap-user")!;
    const manual = LocalKeyNostrSigner.fromSecretKey(generateSecretKey(), {
      persist: true,
      acknowledgedRisk: true,
      driver,
    });
    setNostrSigner(manual, "signer-bootstrap-user");
    expect(await ensurePersistedNostrSignerLoaded("signer-bootstrap-user")).toBe(true);
    expect(getNostrSigner()).toBe(manual);
  });
});