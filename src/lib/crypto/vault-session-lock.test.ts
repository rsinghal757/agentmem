import { beforeEach, describe, expect, test } from "bun:test";
import { mutate } from "swr";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import {
  purgeDecryptedVaultCaches,
  vaultCacheValueContainsPlaintext,
  vaultSwrCacheHasEntry,
} from "@/lib/vault/client/purge-vault-caches";
import {
  flushVaultSessionLockPurgeForTests,
  registerVaultLockPurgeHandler,
  resetVaultLockEpochForTests,
} from "./vault-session-lock";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";

describe("vault session lock cache purge", () => {
  let session: VaultKeySession;

  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
    resetVaultLockEpochForTests();
    registerVaultLockPurgeHandler(() => purgeDecryptedVaultCaches());
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
  });

  test("lock purges SWR vault caches of decrypted plaintext", async () => {
    const cacheKey = ["vault-file", "local:user:lk0", "secret.md"] as const;
    const needle = "super-secret-plaintext";
    await mutate(cacheKey, { content: needle }, false);
    expect(vaultCacheValueContainsPlaintext(
      await mutate(cacheKey),
      needle,
    )).toBe(true);

    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    session.lock();
    await flushVaultSessionLockPurgeForTests();

    expect(vaultSwrCacheHasEntry(cacheKey)).toBe(false);
  });

  test("purgeDecryptedVaultCaches clears vault graph and search keys", async () => {
    const needle = "graph-plaintext-node";
    await mutate(["vault-graph", "hosted:u:lk0"], { nodes: [{ title: needle }] }, false);
    await mutate(["vault-search", "hosted:u:lk0", "q", "hybrid", 20], [{ snippet: needle }], false);

    await purgeDecryptedVaultCaches();

    expect(vaultSwrCacheHasEntry(["vault-graph", "hosted:u:lk0"])).toBe(false);
    expect(vaultSwrCacheHasEntry(["vault-search", "hosted:u:lk0", "q", "hybrid", 20])).toBe(
      false,
    );
  });
});