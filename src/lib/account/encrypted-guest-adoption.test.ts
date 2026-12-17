/**
 * REPRO / regression: encrypted guest → Clerk adoption must be consent-based,
 * reseal under the destination identity, verify readability, and abort without
 * switching / corrupting the guest vault on failure.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import { adoptLocalGuestVaultOnSignIn } from "@/lib/account/local-guest-identity";
import {
  adoptEncryptedLocalGuestVaultOnSignIn,
  EncryptedGuestAdoptionError,
  localGuestVaultRequiresEncryptedAdoptionConsent,
} from "@/lib/account/encrypted-guest-adoption";
import {
  beginEncryptedGuestAdoptionPrompt,
  clearEncryptedGuestAdoptionGate,
  getEncryptedGuestAdoptionDecision,
  getPendingEncryptedGuestAdoption,
  resetEncryptedGuestAdoptionGateForTests,
  resolveEncryptedGuestAdoptionConsent,
} from "@/lib/account/guest-adoption-consent";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("consent-based encrypted guest adoption", () => {
  const guestId = "local-guest:enc-adopt";
  const clerkId = "user_clerk_adopt_A";
  const SECRET = "GUEST_ENCRYPTED_SECRET_body_q8";
  const passphrase = "guest-adopt-pw";
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    await resetAccountScopeForTests();
    resetEncryptedGuestAdoptionGateForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    resetVaultKeySessionForTests(null);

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
    await storage.write(guestId, "keep/secret.md", SECRET);
    guestSession.lock();
  });

  afterEach(async () => {
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    resetEncryptedGuestAdoptionGateForTests();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO: silent inner-storage adopt leaves destination unreadable (AAD mismatch)", async () => {
    expect(
      await localGuestVaultRequiresEncryptedAdoptionConsent({
        guestUserId: guestId,
        storage: inner,
        baseStorage: ls,
      }),
    ).toBe(true);

    // Legacy silent path copies raw ciphertext without reseal.
    const adopted = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });
    expect(adopted.notesImported).toBe(1);

    const raw = await inner.read(clerkId, "keep/secret.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.unlock(passphrase);
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    await expect(clerkStorage.read(clerkId, "keep/secret.md")).rejects.toThrow();
  });

  test("REPRO/regression: encrypted adoption refuses without explicit consent", async () => {
    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        // @ts-expect-error intentional missing consent
        consent: "nope",
        guestPassphrase: passphrase,
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });
    expect(getPendingEncryptedGuestAdoption()).toEqual({
      guestUserId: guestId,
      clerkUserId: clerkId,
      needsGuestPassphrase: true,
      needsDestinationPassphrase: false,
    });
    expect(getEncryptedGuestAdoptionDecision()).toBeNull();
  });

  test("regression: consent + decrypt → reseal → verify makes destination readable", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });
    resolveEncryptedGuestAdoptionConsent({
      decision: "adopt_encrypted",
      passphrase,
    });
    expect(getEncryptedGuestAdoptionDecision()).toBe("adopt_encrypted");

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: passphrase,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    // Guest vault remains intact.
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.unlock(passphrase);
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    expect(await guestStorage.read(guestId, "keep/secret.md")).toBe(SECRET);
    guestSession.lock();

    // Destination is readable under clerk identity.
    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.unlock(passphrase);
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    expect(await clerkStorage.read(clerkId, "keep/secret.md")).toBe(SECRET);
    const raw = await inner.read(clerkId, "keep/secret.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(raw).not.toContain(SECRET);

    clearEncryptedGuestAdoptionGate();
    expect(getPendingEncryptedGuestAdoption()).toBeNull();
  });

  test("regression: wrong passphrase aborts without switching or corrupting guest", async () => {
    const activeBefore = getActiveAccountUserId();

    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: "wrong-passphrase",
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toMatchObject({ code: "guest_decrypt_failed" });

    expect(getActiveAccountUserId()).toBe(activeBefore);
    expect(await inner.read(clerkId, "keep/secret.md")).toBeNull();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.unlock(passphrase);
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    expect(await guestStorage.read(guestId, "keep/secret.md")).toBe(SECRET);
  });

  test("regression: adoption rollback restores destination encryption key and flag", async () => {
    const { readWrappedVaultKey, readVaultEncryptionEnabled } = await import(
      "@/lib/crypto/vault-key-storage"
    );

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriverBefore = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriverBefore)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriverBefore)).toBe(false);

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

    expect(await inner.read(clerkId, "keep/secret.md")).toBeNull();
    expect(readWrappedVaultKey(clerkDriverBefore)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriverBefore)).toBe(false);

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.unlock(passphrase);
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    expect(await guestStorage.read(guestId, "keep/secret.md")).toBe(SECRET);
  });
});
