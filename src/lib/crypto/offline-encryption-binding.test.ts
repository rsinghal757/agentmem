/**
 * REPRO / regression: encrypted offline cold-start must fail closed until the
 * account-scoped encryption binding is established and unlocked.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  clearAccountScope,
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "./encrypted-vault-storage";
import {
  accountHasLocalEncryptionBinding,
  assertAccountEncryptionBindingReady,
  resolveOfflineVaultAccessGate,
} from "./offline-encryption-binding";
import {
  getVaultKeySession,
  resetVaultKeySessionForTests,
  VaultLockedError,
  VaultKeySession,
} from "./vault-session";
import { setPbkdf2IterationsOverrideForTests } from "./constants";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("encrypted offline cold-start binding (fail closed)", () => {
  const userId = "local-guest:cold-start-enc";
  const SECRET = "COLD_START_SECRET_NOTE_BODY_zz91";
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    await resetAccountScopeForTests();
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
  });

  afterEach(async () => {
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO/regression: unbound cold-start detects encryption binding and gates access", async () => {
    await bindAccountScope({ userId, rememberedUserId: userId });
    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "cold-start-pw",
      acknowledgedLockout: true,
    });

    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await storage.prepareEncryptionAtRest(userId);
    await storage.write(userId, "inbox/secret.md", SECRET);
    const rawWhileBound = await inner.read(userId, "inbox/secret.md");
    expect(isEncryptedNoteEnvelope(rawWhileBound!)).toBe(true);

    // Simulate cold reload / SW offline shell: in-memory scope cleared, wrap remains.
    session.lock();
    await clearAccountScope({ reason: "sign_out", previousUserId: userId });
    resetVaultKeySessionForTests(null);
    expect(getActiveAccountUserId()).toBeNull();
    expect(accountHasLocalEncryptionBinding(userId, ls)).toBe(true);

    const unboundSession = getVaultKeySession();
    expect(unboundSession.isEncryptionEnabled()).toBe(false);

    const gate = resolveOfflineVaultAccessGate({
      rememberedUserId: userId,
      activeUserId: getActiveAccountUserId(),
      encryptionEnabledOnActiveSession: unboundSession.isEncryptionEnabled(),
      vaultUnlocked: unboundSession.isUnlocked(),
      rememberedUserHasEncryptionBinding: accountHasLocalEncryptionBinding(userId, ls),
    });
    expect(gate.status).toBe("bind_required");

    expect(() =>
      assertAccountEncryptionBindingReady({
        userId,
        encryptionEnabledOnActiveSession: unboundSession.isEncryptionEnabled(),
        vaultUnlocked: unboundSession.isUnlocked(),
        accountHasEncryptionBinding: true,
        activeUserId: null,
      }),
    ).toThrow(VaultLockedError);
  });

  test("REPRO/regression: unbound cold-start must not plaintext-write over ciphertext", async () => {
    await bindAccountScope({ userId, rememberedUserId: userId });
    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "cold-start-pw",
      acknowledgedLockout: true,
    });

    const bound = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await bound.prepareEncryptionAtRest(userId);
    await bound.write(userId, "inbox/secret.md", SECRET);

    session.lock();
    await clearAccountScope({ reason: "sign_out", previousUserId: userId });
    resetVaultKeySessionForTests(null);

    // Live access mirrors production getClientVaultStorage() after cold start.
    const liveAccess = {
      encryptionEnabled: () => getVaultKeySession().isEncryptionEnabled(),
      getUnlockedSession: () => getVaultKeySession().getUnlocked(),
      getCryptoEpoch: () => getVaultKeySession().getCryptoEpoch(),
      accountEncryptionBound: (uid: string) =>
        accountHasLocalEncryptionBinding(uid, ls),
    };
    const cold = new EncryptedVaultStorage(inner, liveAccess);

    await expect(cold.write(userId, "inbox/secret.md", "plaintext-overwrite")).rejects.toBeInstanceOf(
      VaultLockedError,
    );
    await expect(cold.read(userId, "inbox/secret.md")).rejects.toBeInstanceOf(VaultLockedError);

    const raw = await inner.read(userId, "inbox/secret.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(raw).not.toContain("plaintext-overwrite");
    expect(raw).not.toContain(SECRET);
  });

  test("regression: after bind + unlock, encrypted offline vault is readable again", async () => {
    await bindAccountScope({ userId, rememberedUserId: userId });
    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase: "cold-start-pw",
      acknowledgedLockout: true,
    });
    const storage = new EncryptedVaultStorage(inner, {
      ...buildVaultCryptoAccess(session),
      accountEncryptionBound: (uid) => accountHasLocalEncryptionBinding(uid, ls),
    });
    await storage.prepareEncryptionAtRest(userId);
    await storage.write(userId, "inbox/secret.md", SECRET);
    session.lock();
    await clearAccountScope({ reason: "sign_out", previousUserId: userId });
    resetVaultKeySessionForTests(null);

    await bindAccountScope({ userId, rememberedUserId: userId });
    const rebound = getAccountScopedStorageDriver(userId)!;
    const session2 = new VaultKeySession(rebound);
    resetVaultKeySessionForTests(session2);
    expect(session2.isEncryptionEnabled()).toBe(true);
    expect(
      resolveOfflineVaultAccessGate({
        rememberedUserId: userId,
        activeUserId: userId,
        encryptionEnabledOnActiveSession: true,
        vaultUnlocked: false,
        rememberedUserHasEncryptionBinding: true,
      }).status,
    ).toBe("unlock_required");

    await session2.unlock("cold-start-pw");
    const restored = new EncryptedVaultStorage(inner, {
      ...buildVaultCryptoAccess(session2),
      accountEncryptionBound: (uid) => accountHasLocalEncryptionBinding(uid, ls),
    });
    expect(await restored.read(userId, "inbox/secret.md")).toBe(SECRET);
    expect(
      resolveOfflineVaultAccessGate({
        rememberedUserId: userId,
        activeUserId: userId,
        encryptionEnabledOnActiveSession: true,
        vaultUnlocked: true,
        rememberedUserHasEncryptionBinding: true,
      }).status,
    ).toBe("open");
  });
});
