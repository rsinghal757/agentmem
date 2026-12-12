/**
 * Regression: clearing / confirming / cancelling the encrypted guest adoption
 * consent gate must transition to the intended account without re-firing with
 * the stale guest id.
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
import { syncAccountScopeFromAuth } from "@/lib/account/account-scope-host-sync";
import {
  beginEncryptedGuestAdoptionPrompt,
  clearEncryptedGuestAdoptionGate,
  getEncryptedGuestAdoptionDecision,
  getPendingEncryptedGuestAdoption,
  resetEncryptedGuestAdoptionGateForTests,
  resolveEncryptedGuestAdoptionConsent,
  subscribeEncryptedGuestAdoption,
} from "@/lib/account/guest-adoption-consent";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  rememberVaultUserId,
  setOfflineVaultUserStorageForTests,
} from "@/lib/vault/client/offline-vault-user";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("AccountScopeHost consent gate transitions", () => {
  const guestId = "local-guest:scope-host";
  const clerkId = "user_clerk_scope_host";
  const passphrase = "scope-host-pw";
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    await resetAccountScopeForTests();
    resetEncryptedGuestAdoptionGateForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    resetVaultKeySessionForTests(null);

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    rememberVaultUserId(guestId);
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
    await storage.write(guestId, "keep/secret.md", "SECRET_SCOPE_HOST");
    guestSession.lock();
  });

  afterEach(async () => {
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    resetEncryptedGuestAdoptionGateForTests();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setOfflineVaultUserStorageForTests(null);
  });

  test("pending consent keeps guest bound and does not switch to clerk", async () => {
    const bound = await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });
    expect(bound).toBe(guestId);
    expect(getActiveAccountUserId()).toBe(guestId);
    expect(getPendingEncryptedGuestAdoption()).toEqual({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });
    expect(getEncryptedGuestAdoptionDecision()).toBeNull();
  });

  test("skip (cancel) clears gate and binds clerk without re-prompting guest", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });

    let subscriberRuns = 0;
    const seenPending: Array<ReturnType<typeof getPendingEncryptedGuestAdoption>> =
      [];
    const unsubscribe = subscribeEncryptedGuestAdoption(() => {
      subscriberRuns += 1;
      seenPending.push(getPendingEncryptedGuestAdoption());
    });

    resolveEncryptedGuestAdoptionConsent({ decision: "skip" });
    const bound = await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });
    unsubscribe();

    expect(bound).toBe(clerkId);
    expect(getActiveAccountUserId()).toBe(clerkId);
    expect(getPendingEncryptedGuestAdoption()).toBeNull();
    expect(getEncryptedGuestAdoptionDecision()).toBeNull();

    // A later sync (as if subscriber re-entered after clear) must not revive guest.
    const again = await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });
    expect(again).toBe(clerkId);
    expect(getPendingEncryptedGuestAdoption()).toBeNull();
    expect(subscriberRuns).toBeGreaterThan(0);
    expect(seenPending.some((p) => p == null)).toBe(true);
  });

  test("confirm adopt binds clerk and clearing gate does not re-bind guest", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });
    resolveEncryptedGuestAdoptionConsent({
      decision: "adopt_encrypted",
      passphrase,
    });

    const bound = await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });
    expect(bound).toBe(clerkId);
    expect(getActiveAccountUserId()).toBe(clerkId);
    expect(getPendingEncryptedGuestAdoption()).toBeNull();

    // Simulate gate-clear subscriber re-entry after success.
    clearEncryptedGuestAdoptionGate();
    const again = await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });
    expect(again).toBe(clerkId);
    expect(getPendingEncryptedGuestAdoption()).toBeNull();
    expect(getActiveAccountUserId()).toBe(clerkId);
  });
});
