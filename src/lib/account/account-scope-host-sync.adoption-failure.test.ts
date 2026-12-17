/**
 * P1-2: adoption failures (especially rollback_conflict) must reach consent
 * state — not be swallowed into a silent re-prompt.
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
  EncryptedGuestAdoptionError,
} from "@/lib/account/encrypted-guest-adoption";
import {
  beginEncryptedGuestAdoptionPrompt,
  getPendingEncryptedGuestAdoption,
  resetEncryptedGuestAdoptionGateForTests,
  resolveEncryptedGuestAdoptionConsent,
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

describe("AccountScopeHost adoption failure surfacing", () => {
  const guestId = "local-guest:scope-host-fail";
  const clerkId = "user_clerk_scope_host_fail";
  const passphrase = "scope-host-fail-pw";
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
    await storage.write(guestId, "keep/secret.md", "SECRET_SCOPE_HOST_FAIL");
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

  test("rollback_conflict publishes code + conflicts to adoption state (not silent re-prompt)", async () => {
    const conflicts = [
      {
        kind: "sealed_head_restore" as const,
        path: "existing.md",
        reason: "destination_head_changed_during_rollback",
      },
      {
        kind: "encryption_binding_retained" as const,
        reason: "surviving_ciphertext_depends_on_installed_key",
      },
    ];

    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
      needsGuestPassphrase: true,
      needsDestinationPassphrase: false,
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
      adoptEncryptedLocalGuestVaultOnSignIn: async () => {
        throw new EncryptedGuestAdoptionError(
          "rollback_conflict",
          "adoption_rollback_incomplete",
          { rollbackConflicts: conflicts },
        );
      },
    });

    expect(bound).toBe(guestId);
    expect(getActiveAccountUserId()).toBe(guestId);

    const pending = getPendingEncryptedGuestAdoption();
    expect(pending).not.toBeNull();
    expect(pending?.failure?.code).toBe("rollback_conflict");
    expect(pending?.failure?.rollbackConflicts).toEqual(conflicts);
    // Must not look like a clean silent re-prompt with no failure payload.
    expect(pending?.failure).toBeDefined();
  });

  test("subscriber re-entry after retained destination binding keeps rollback_conflict visible", async () => {
    const conflicts = [
      {
        kind: "encryption_binding_retained" as const,
        reason: "surviving_ciphertext_depends_on_installed_key",
      },
    ];

    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
      needsGuestPassphrase: true,
      needsDestinationPassphrase: false,
    });
    resolveEncryptedGuestAdoptionConsent({
      decision: "adopt_encrypted",
      passphrase,
    });

    await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
      adoptEncryptedLocalGuestVaultOnSignIn: async () => {
        throw new EncryptedGuestAdoptionError(
          "rollback_conflict",
          "adoption_rollback_incomplete",
          { rollbackConflicts: conflicts },
        );
      },
    });

    // Simulate rollback retaining the guest-installed destination wrap/key.
    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.enableEncryption({
      passphrase,
      acknowledgedLockout: true,
    });
    clerkSession.lock();
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    rememberVaultUserId(guestId);
    resetVaultKeySessionForTests(null);

    // Consent emit queues another AccountScopeHost pass.
    await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
    });

    const pending = getPendingEncryptedGuestAdoption();
    expect(pending?.failure?.code).toBe("rollback_conflict");
    expect(pending?.failure?.rollbackConflicts).toEqual(conflicts);
    expect(getActiveAccountUserId()).toBe(guestId);
  });

  test("non-conflict adoption errors publish their code (not swallowed)", async () => {
    beginEncryptedGuestAdoptionPrompt({
      guestUserId: guestId,
      clerkUserId: clerkId,
    });
    resolveEncryptedGuestAdoptionConsent({
      decision: "adopt_encrypted",
      passphrase,
    });

    await syncAccountScopeFromAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: clerkId,
      getInnerStorage: () => inner,
      getClientStorage: () => inner,
      adoptEncryptedLocalGuestVaultOnSignIn: async () => {
        throw new EncryptedGuestAdoptionError(
          "guest_decrypt_failed",
          "wrong_guest_passphrase",
        );
      },
    });

    const pending = getPendingEncryptedGuestAdoption();
    expect(pending?.failure?.code).toBe("guest_decrypt_failed");
    expect(pending?.failure?.rollbackConflicts ?? []).toEqual([]);
  });
});
