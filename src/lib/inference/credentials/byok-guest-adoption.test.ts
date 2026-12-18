/**
 * REPRO / regression: guest → signed-in BYOK adoption must not leave credentials
 * sealed under the guest AAD while reporting them as configured for the
 * destination identity.
 *
 * Option A: unwrap with guest userId and rewrap under the Clerk userId during
 * adoption; roll back any destination write if adoption fails.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "crypto";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import {
  adoptLocalGuestVaultOnSignIn,
  ensureLocalGuestVaultUserId,
} from "@/lib/account/local-guest-identity";
import {
  adoptEncryptedLocalGuestVaultOnSignIn,
} from "@/lib/account/encrypted-guest-adoption";
import { scopedStorageKey } from "@/lib/account/user-scoped-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
  hasByokCredentialsConfigured,
  readByokApiKey,
  readByokCredentialRecord,
  saveByokCredentials,
} from "./storage";
import {
  rewrapByokCredentialsForAdoption,
  rollbackRewrappedByokCredentialsIfUnchanged,
} from "./adoption-rewrap";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

const API_KEY = "sk-guest-byok-secret-wwww";

describe("BYOK guest → signed-in adoption (option A rewrap)", () => {
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    await resetAccountScopeForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: ls,
    });
  });

  afterEach(async () => {
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO: never report an unreadable adopted BYOK credential as configured", async () => {
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "true";
    const vault = new IndexedDbVaultStorage(
      indexedDB,
      `byok-adopt-repro-${randomUUID()}`,
    );
    const guest = ensureLocalGuestVaultUserId();
    await bindAccountScope({ userId: guest, rememberedUserId: guest });
    await vault.write(guest, "keep/note.md", "guest note");

    const guestDriver = getAccountScopedStorageDriver(guest)!;
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      { userId: guest },
    );
    expect(hasByokCredentialsConfigured(guestDriver)).toBe(true);
    expect(await readByokApiKey(guestDriver, { userId: guest })).toBe(API_KEY);

    const clerkId = "user_clerk_byok_adopt";
    await adoptLocalGuestVaultOnSignIn({
      guestUserId: guest,
      clerkUserId: clerkId,
      storage: vault,
      baseStorage: ls,
    });

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const configured = hasByokCredentialsConfigured(clerkDriver);
    const readable = await readByokApiKey(clerkDriver, { userId: clerkId });

    // Forbidden: presence-only "configured" with ciphertext that cannot unwrap
    // under the destination identity.
    expect(configured && readable == null).toBe(false);
    if (configured) {
      expect(readable).toBe(API_KEY);
    }
  });

  test("after plaintext adoption destination decrypts BYOK under clerk AAD", async () => {
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "true";
    const vault = new IndexedDbVaultStorage(
      indexedDB,
      `byok-adopt-ok-${randomUUID()}`,
    );
    const guest = ensureLocalGuestVaultUserId();
    await bindAccountScope({ userId: guest, rememberedUserId: guest });
    await vault.write(guest, "keep/note.md", "guest note");

    const guestDriver = getAccountScopedStorageDriver(guest)!;
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      { userId: guest },
    );

    const clerkId = "user_clerk_byok_ok";
    const result = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guest,
      clerkUserId: clerkId,
      storage: vault,
      baseStorage: ls,
    });
    expect(result.keysMigrated).toContain(BYOK_CREDENTIALS_STORAGE_KEY);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(true);
    expect(await readByokApiKey(clerkDriver, { userId: clerkId })).toBe(API_KEY);
    // Still sealed under guest — destination record must not unwrap as guest.
    expect(await readByokApiKey(clerkDriver, { userId: guest })).toBeNull();
    // Guest copy remains intact.
    expect(await readByokApiKey(guestDriver, { userId: guest })).toBe(API_KEY);
  });

  test("rewrap skips when destination BYOK appears before the final write", async () => {
    const guestId = "local-guest:byok-race";
    const clerkId = "user_clerk_byok_race";
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      { userId: guestId },
    );

    let byokReads = 0;
    const racingBase = {
      getItem: (k: string) => {
        if (k === scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkId)) {
          byokReads += 1;
          // After the initial empty check, inject a concurrent destination
          // credential so the post-prepare write guard must skip.
          if (byokReads >= 2 && ls.getItem(k) == null) {
            ls.setItem(
              k,
              JSON.stringify({
                version: 1,
                providerKind: "openai",
                providerId: "openai",
                modelId: "gpt-4o-mini",
                keyHint: "zzzz",
                wrapMode: "device",
                ivB64: "dGVzdGl2",
                ctB64: "dGVzdGN0",
                updatedAt: new Date().toISOString(),
              }),
            );
          }
        }
        return ls.getItem(k);
      },
      setItem: (k: string, v: string) => ls.setItem(k, v),
      removeItem: (k: string) => ls.removeItem(k),
    };

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const result = await rewrapByokCredentialsForAdoption({
      guestUserId: guestId,
      clerkUserId: clerkId,
      base: racingBase,
    });
    expect(result.status).toBe("skipped_destination_occupied");
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    // Destination slot must still hold the concurrent record (hint zzzz), not guest.
    expect(readByokCredentialRecord(clerkDriver)?.keyHint).toBe("zzzz");
    expect(await readByokApiKey(guestDriver, { userId: guestId })).toBe(API_KEY);
  });

  test("rollback leaves no half-rewrapped BYOK on the destination", async () => {
    const guestId = "local-guest:byok-rollback";
    const clerkId = "user_clerk_byok_rollback";
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      { userId: guestId },
    );

    const rewrap = await rewrapByokCredentialsForAdoption({
      guestUserId: guestId,
      clerkUserId: clerkId,
      base: ls,
    });
    expect(rewrap.status).toBe("rewrapped");
    if (rewrap.status !== "rewrapped") {
      throw new Error("expected rewrap");
    }

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(true);
    expect(await readByokApiKey(clerkDriver, { userId: clerkId })).toBe(API_KEY);

    const rolled = rollbackRewrappedByokCredentialsIfUnchanged({
      clerkUserId: clerkId,
      base: ls,
      writtenRaw: rewrap.writtenRaw,
    });
    expect(rolled).toBe(true);
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(false);
    expect(
      ls.getItem(scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkId)),
    ).toBeNull();
    // Guest credential untouched and still usable.
    expect(await readByokApiKey(guestDriver, { userId: guestId })).toBe(API_KEY);
  });

  test("encrypted adoption failure rolls back destination BYOK rewrap", async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    const guestId = "local-guest:byok-enc-rb";
    const clerkId = "user_clerk_byok_enc_rb";
    const passphrase = "byok-enc-adopt-pw";
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase,
      acknowledgedLockout: true,
    });
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await storage.prepareEncryptionAtRest(guestId);
    await storage.write(guestId, "keep/secret.md", "secret-body");
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      {
        userId: guestId,
        vaultKey: guestSession.getUnlocked()?.vaultKey ?? null,
      },
    );
    expect(readByokCredentialRecord(guestDriver)?.wrapMode).toBe("vault");
    guestSession.lock();

    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId) {
              throw new Error("forced_destination_write_fail");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId) {
              throw new Error("forced_destination_write_fail");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: passphrase,
        storage: failingStorage as typeof inner,
        baseStorage: ls,
      }),
    ).rejects.toMatchObject({ code: "reseal_failed" });

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(false);
    expect(
      ls.getItem(scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkId)),
    ).toBeNull();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriverAfter = getAccountScopedStorageDriver(guestId)!;
    const guestSessionAfter = new VaultKeySession(guestDriverAfter);
    resetVaultKeySessionForTests(guestSessionAfter);
    await guestSessionAfter.unlock(passphrase);
    expect(
      await readByokApiKey(guestDriverAfter, {
        userId: guestId,
        vaultKey: guestSessionAfter.getUnlocked()?.vaultKey ?? null,
      }),
    ).toBe(API_KEY);
  });

  test("encrypted adoption with unreadable guest BYOK does not configure destination", async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    const guestId = "local-guest:byok-enc-corrupt";
    const clerkId = "user_clerk_byok_enc_corrupt";
    const passphrase = "byok-enc-corrupt-pw";
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase,
      acknowledgedLockout: true,
    });
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await storage.prepareEncryptionAtRest(guestId);
    await storage.write(guestId, "keep/secret.md", "secret-body");

    // Parseable record that cannot unwrap under the guest AAD — rewrap must
    // skip, and migrateNonVaultIsolatedKeys must not byte-copy BYOK.
    guestDriver.setItem(
      BYOK_CREDENTIALS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        keyHint: "dead",
        wrapMode: "device",
        ivB64: "dGVzdGl2MTIzNDU2Nzg=",
        ctB64: "Y29ycnVwdC1ieW9rLWNpcZW1lcmQ=",
        updatedAt: new Date().toISOString(),
      }),
    );
    expect(hasByokCredentialsConfigured(guestDriver)).toBe(true);
    expect(await readByokApiKey(guestDriver, { userId: guestId })).toBeNull();
    guestSession.lock();

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: passphrase,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);
    expect(result.keysMigrated).not.toContain(BYOK_CREDENTIALS_STORAGE_KEY);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(false);
    expect(
      ls.getItem(scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkId)),
    ).toBeNull();
  });

  test("rollback leaves destination BYOK alone when bytes changed after rewrap", async () => {
    const guestId = "local-guest:byok-rb-changed";
    const clerkId = "user_clerk_byok_rb_changed";
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    await saveByokCredentials(
      guestDriver,
      {
        providerKind: "openai",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        apiKey: API_KEY,
      },
      { userId: guestId },
    );

    const rewrap = await rewrapByokCredentialsForAdoption({
      guestUserId: guestId,
      clerkUserId: clerkId,
      base: ls,
    });
    expect(rewrap.status).toBe("rewrapped");
    if (rewrap.status !== "rewrapped") {
      throw new Error("expected rewrap");
    }

    const destKey = scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkId);
    const concurrentRaw = JSON.stringify({
      version: 1,
      providerKind: "openai",
      providerId: "openai",
      modelId: "gpt-4o-mini",
      keyHint: "zzzz",
      wrapMode: "device",
      ivB64: "Y29uY3VycmVudGl2",
      ctB64: "Y29uY3VycmVudGN0",
      updatedAt: new Date().toISOString(),
    });
    ls.setItem(destKey, concurrentRaw);

    const rolled = rollbackRewrappedByokCredentialsIfUnchanged({
      clerkUserId: clerkId,
      base: ls,
      writtenRaw: rewrap.writtenRaw,
    });
    expect(rolled).toBe(false);
    expect(ls.getItem(destKey)).toBe(concurrentRaw);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(hasByokCredentialsConfigured(clerkDriver)).toBe(true);
    expect(readByokCredentialRecord(clerkDriver)?.keyHint).toBe("zzzz");
    expect(await readByokApiKey(guestDriver, { userId: guestId })).toBe(API_KEY);
  });
});
