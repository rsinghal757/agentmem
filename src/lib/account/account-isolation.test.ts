/**
 * P0-1 account isolation regression suite.
 *
 * Reproduces the pre-fix cross-account leak surface (global Nostr signer,
 * vault key session, relay/sync consent, runtime snapshot) and asserts that
 * Account B never inherits Account A's secrets after sign-out / switch.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  bindAccountScope,
  clearAccountScope,
  getActiveAccountUserId,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import {
  ACCOUNT_ISOLATED_STORAGE_KEYS,
  createUserScopedStorageDriver,
  migrateLegacyUnscopedKeysToUser,
  quarantineLegacyUnscopedKeys,
  scopedStorageKey,
} from "@/lib/account/user-scoped-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { setClientVaultStorage, getClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  clearRememberedVaultUserId,
  readOfflineVaultUserId,
  rememberVaultUserId,
  setOfflineVaultUserStorageForTests,
} from "@/lib/vault/client/offline-vault-user";
import { clearOfflineVaultIdentityOnSignOut } from "@/lib/vault/client/clear-offline-vault-identity";
import { resolveClientRelaySyncContext } from "@/lib/vault/client/relay-sync-context";
import { LocalKeyNostrSigner } from "@/lib/nostr/signers/local-key-signer";
import {
  ensurePersistedNostrSignerLoaded,
  getNostrSigner,
  setNostrSigner,
} from "@/lib/nostr/signer";
import {
  LOCAL_NOSTR_KEY_STORAGE_KEY,
  hasLocalNostrKeyRecord,
} from "@/lib/nostr/local-key-storage";
import {
  RELAY_SETTINGS_STORAGE_KEY,
  writeLocalRelaySettings,
  readLocalRelaySettings,
} from "@/lib/nostr/relay/relay-settings";
import {
  getVaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { WRAPPED_VAULT_KEY_STORAGE_KEY } from "@/lib/crypto/constants";
import { deriveSyncVaultIdFromPubkey } from "@/lib/nostr/relay/local-vault-id";
import {
  patchRelaySyncRuntime,
  readRelaySyncRuntimeSnapshot,
} from "@/lib/nostr/sync/sync-runtime-state";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("P0-1 account isolation", () => {
  let ls: ReturnType<typeof memoryStorage>;
  let rememberedLs: ReturnType<typeof memoryStorage>;
  let inner: IndexedDbVaultStorage;

  beforeEach(async () => {
    ensureAccountRuntimeTeardownRegistered();
    await resetAccountScopeForTests();
    ls = memoryStorage();
    rememberedLs = memoryStorage();
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(rememberedLs);
    setNostrSigner(null);
    resetVaultKeySessionForTests(null);
    clearRememberedVaultUserId();
    inner = new IndexedDbVaultStorage(indexedDB, `p01-${randomUUID()}`);
    setClientVaultStorage(inner);
  });

  afterEach(async () => {
    setClientVaultStorage(null);
    setNostrSigner(null);
    resetVaultKeySessionForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    clearRememberedVaultUserId();
    setOfflineVaultUserStorageForTests(null);
  });

  async function signInAs(userId: string) {
    const previousRemembered = readOfflineVaultUserId();
    await bindAccountScope({
      userId,
      rememberedUserId: previousRemembered,
    });
    rememberVaultUserId(userId);
  }

  async function explicitSignOut() {
    // Production sign-out path: clears remembered id and tears down runtime.
    clearOfflineVaultIdentityOnSignOut();
    // Await any in-flight teardown started by the void clearAccountScope call.
    await clearAccountScope({ reason: "sign_out" });
    expect(readOfflineVaultUserId()).toBeNull();
    expect(getActiveAccountUserId()).toBeNull();
  }

  test("scoped storage keys isolate logical records per user", () => {
    const a = createUserScopedStorageDriver(ls, "user_A");
    const b = createUserScopedStorageDriver(ls, "user_B");
    a.setItem(RELAY_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, syncEnabled: true, relayUrls: ["wss://a"] }));
    b.setItem(RELAY_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, syncEnabled: false, relayUrls: ["wss://b"] }));
    expect(a.getItem(RELAY_SETTINGS_STORAGE_KEY)).toContain("wss://a");
    expect(b.getItem(RELAY_SETTINGS_STORAGE_KEY)).toContain("wss://b");
    expect(ls.getItem(RELAY_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(scopedStorageKey(RELAY_SETTINGS_STORAGE_KEY, "user_A"))).toContain("wss://a");
  });

  test("legacy unscoped keys migrate only to the owning user; otherwise quarantine", () => {
    ls.setItem(LOCAL_NOSTR_KEY_STORAGE_KEY, JSON.stringify({ version: 2, pubkeyHex: "aa" }));
    ls.setItem(RELAY_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, syncEnabled: true, relayUrls: [] }));

    quarantineLegacyUnscopedKeys(ls);
    expect(ls.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(`${LOCAL_NOSTR_KEY_STORAGE_KEY}::orphaned`)).not.toBeNull();

    ls.setItem(WRAPPED_VAULT_KEY_STORAGE_KEY, '{"v":1}');
    migrateLegacyUnscopedKeysToUser(ls, "user_A");
    expect(ls.getItem(WRAPPED_VAULT_KEY_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(scopedStorageKey(WRAPPED_VAULT_KEY_STORAGE_KEY, "user_A"))).toBe('{"v":1}');
    expect(ls.getItem(scopedStorageKey(WRAPPED_VAULT_KEY_STORAGE_KEY, "user_B"))).toBeNull();
  });

  test("1. Nostr local key: B does not auto-load A's signer after sign-out", async () => {
    await signInAs("user_A");
    const secret = generateSecretKey();
    const aPub = getPublicKey(secret);
    const driverA = getAccountScopedStorageDriver("user_A")!;
    const signerA = await LocalKeyNostrSigner.createPersisted(secret, {
      driver: driverA,
      acknowledgedRisk: true,
    });
    setNostrSigner(signerA, "user_A");
    expect(hasLocalNostrKeyRecord(driverA)).toBe(true);
    expect(ls.getItem(LOCAL_NOSTR_KEY_STORAGE_KEY)).toBeNull();

    await explicitSignOut();

    expect(getNostrSigner()).toBeNull();
    expect(await ensurePersistedNostrSignerLoaded()).toBe(false);

    await signInAs("user_B");
    expect(await ensurePersistedNostrSignerLoaded("user_B")).toBe(false);
    expect(getNostrSigner("user_B")).toBeNull();
    const driverB = getAccountScopedStorageDriver("user_B")!;
    expect(hasLocalNostrKeyRecord(driverB)).toBe(false);
    expect(await LocalKeyNostrSigner.exportPersistedNsec(driverB)).toBeNull();

    // A's key remains under A's namespace only.
    expect(await LocalKeyNostrSigner.readPersistedPubkeyHex(driverA)).toBe(aPub);
  });

  test("2. Relay settings + sync consent: B starts with defaults, not A's relays", async () => {
    await signInAs("user_A");
    writeLocalRelaySettings(getAccountScopedStorageDriver("user_A")!, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["wss://relay.user-a-private.example"],
    });
    const secret = generateSecretKey();
    setNostrSigner(
      await LocalKeyNostrSigner.createPersisted(secret, {
        driver: getAccountScopedStorageDriver("user_A")!,
        acknowledgedRisk: true,
      }),
      "user_A",
    );

    await explicitSignOut();
    await signInAs("user_B");

    const settingsB = readLocalRelaySettings(getAccountScopedStorageDriver("user_B")!);
    expect(settingsB.syncEnabled).toBe(false);
    expect(settingsB.relayUrls).toEqual([]);

    // No signer for B → sync context must be null (no cross-account publish).
    expect(resolveClientRelaySyncContext()).toBeNull();
  });

  test("3. Vault encryption session locks on sign-out; B does not inherit A's unlocked key", async () => {
    await signInAs("user_A");
    resetVaultKeySessionForTests(null);
    const sessionA = getVaultKeySession();
    await sessionA.enableEncryption({ passphrase: "user-a-passphrase", acknowledgedLockout: true });
    expect(sessionA.isUnlocked()).toBe(true);
    const aVaultId = sessionA.getWrappedRecord()!.vaultId;

    await explicitSignOut();
    expect(getVaultKeySession().isUnlocked()).toBe(false);
    expect(getVaultKeySession().isEncryptionEnabled()).toBe(false);

    await signInAs("user_B");
    resetVaultKeySessionForTests(null);
    const sessionB = getVaultKeySession();
    expect(sessionB.isEncryptionEnabled()).toBe(false);
    expect(sessionB.isUnlocked()).toBe(false);
    expect(sessionB.getWrappedRecord()).toBeNull();

    // B can enable their own encryption without seeing A's wrap.
    await sessionB.enableEncryption({ passphrase: "user-b-passphrase", acknowledgedLockout: true });
    expect(sessionB.getWrappedRecord()!.vaultId).not.toBe(aVaultId);

    const enc = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(sessionB));
    await enc.write("user_B", "b-note.md", "B secret");
    const raw = await inner.read("user_B", "b-note.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
  });

  test("4. Cross-account publish blocked: B cannot queue under A's pubkey vault id", async () => {
    await signInAs("user_A");
    const secret = generateSecretKey();
    const aVaultId = await deriveSyncVaultIdFromPubkey(getPublicKey(secret));
    setNostrSigner(
      await LocalKeyNostrSigner.createPersisted(secret, {
        driver: getAccountScopedStorageDriver("user_A")!,
        acknowledgedRisk: true,
      }),
      "user_A",
    );
    writeLocalRelaySettings(getAccountScopedStorageDriver("user_A")!, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:1"],
    });

    await explicitSignOut();
    await signInAs("user_B");

    expect(getNostrSigner("user_B")).toBeNull();
    expect(resolveClientRelaySyncContext()).toBeNull();

    const { createTestSyncOutboxStorage } = await import("@/lib/nostr/sync/outbox-storage");
    const { onRevisionCommittedForSync } = await import("@/lib/nostr/sync/sync-coordinator");
    const outbox = createTestSyncOutboxStorage(indexedDB, `p01-outbox-${randomUUID()}`);
    const store = getClientVaultStorage() as IndexedDbVaultStorage;
    await store.write("user_B", "b-private.md", "B private note");
    const head = await store.getNoteHead("user_B", "b-private.md");
    const revision = (await store.getRevision("user_B", head!.currentRevisionId!))!;

    // Without a B signer/context, sync must not publish under A's vault id.
    const ctx = resolveClientRelaySyncContext();
    expect(ctx).toBeNull();
    await onRevisionCommittedForSync({
      userId: "user_B",
      revision,
      signer: null as never,
      settings: { version: 1, syncEnabled: false, relayUrls: [] },
      outbox,
      storage: store,
    }).catch(() => undefined);
    const rows = await outbox.listAllEntriesForUser("user_B");
    expect(rows.every((row) => row.vaultId !== aVaultId)).toBe(true);
  }, 30_000);

  test("5. Relay sync runtime snapshot resets on account change", async () => {
    await signInAs("user_A");
    patchRelaySyncRuntime({
      phase: "error",
      lastError: "user A relay error",
      lastSyncedAt: 123,
      pendingOutboxCount: 7,
      affectedNoteIds: ["note-of-user-a"],
    });

    await explicitSignOut();
    const afterSignOut = readRelaySyncRuntimeSnapshot();
    expect(afterSignOut.lastError).toBeNull();
    expect(afterSignOut.pendingOutboxCount).toBe(0);
    expect(afterSignOut.affectedNoteIds).toEqual([]);

    await signInAs("user_B");
    const afterB = readRelaySyncRuntimeSnapshot();
    expect(afterB.lastError).toBeNull();
    expect(afterB.affectedNoteIds).toEqual([]);
  });

  test("IndexedDB note data stays isolated between user_A and user_B", async () => {
    await inner.write("user_A", "a-only.md", "secret A");
    await inner.write("user_B", "b-only.md", "secret B");
    expect(await inner.read("user_A", "a-only.md")).toBe("secret A");
    expect(await inner.read("user_B", "b-only.md")).toBe("secret B");
    expect(await inner.read("user_B", "a-only.md")).toBeNull();
    expect(await inner.read("user_A", "b-only.md")).toBeNull();
    const pathsB = await inner.list("user_B", "", true);
    expect(pathsB).toContain("b-only.md");
    expect(pathsB.some((p) => p.includes("a-only"))).toBe(false);
  });

  test("ACCOUNT_ISOLATED_STORAGE_KEYS covers signer/vault/relay/consent logical keys", () => {
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(LOCAL_NOSTR_KEY_STORAGE_KEY);
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(RELAY_SETTINGS_STORAGE_KEY);
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(WRAPPED_VAULT_KEY_STORAGE_KEY);
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain("0xmem.vault.encryption-enabled");
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(
      "0xmem.inference.provider-consents.v1",
    );
    expect(ACCOUNT_ISOLATED_STORAGE_KEYS).toContain(
      "0xmem.inference.preferences.v1",
    );
  });

  test("client vault storage crypto access follows the active account session", async () => {
    const { getClientVaultStorage, invalidateClientVaultStorageForAccountTeardown } =
      await import("@/lib/vault/client/local-storage");
    const { isEncryptedNoteEnvelope } = await import("@/lib/crypto/note-envelope");

    await signInAs("user_A");
    resetVaultKeySessionForTests(null);
    invalidateClientVaultStorageForAccountTeardown();
    const sessionA = getVaultKeySession();
    await sessionA.enableEncryption({
      passphrase: "user-a-passphrase",
      acknowledgedLockout: true,
    });
    const storage = getClientVaultStorage();
    await storage.write("user_A", "a-enc.md", "secret A");
    expect(isEncryptedNoteEnvelope((await inner.read("user_A", "a-enc.md"))!)).toBe(true);

    await explicitSignOut();
    await signInAs("user_B");
    resetVaultKeySessionForTests(null);
    invalidateClientVaultStorageForAccountTeardown();
    // Same getClientVaultStorage singleton path must not seal with A's leftover session.
    const storageB = getClientVaultStorage();
    await storageB.write("user_B", "b-plain.md", "plain B");
    expect(isEncryptedNoteEnvelope((await inner.read("user_B", "b-plain.md"))!)).toBe(false);

    const sessionB = getVaultKeySession();
    await sessionB.enableEncryption({
      passphrase: "user-b-passphrase",
      acknowledgedLockout: true,
    });
    await storageB.write("user_B", "b-enc.md", "secret B");
    expect(isEncryptedNoteEnvelope((await inner.read("user_B", "b-enc.md"))!)).toBe(true);
  });

  test("stale ensurePersistedNostrSignerLoaded does not reinstall after teardown", async () => {
    await signInAs("user_A");
    const secret = generateSecretKey();
    const driverA = getAccountScopedStorageDriver("user_A")!;
    await LocalKeyNostrSigner.createPersisted(secret, {
      driver: driverA,
      acknowledgedRisk: true,
    });

    let releaseLoad: (() => void) | null = null;
    const loadBarrier = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const originalLoad = LocalKeyNostrSigner.prototype.loadFromStorage;
    LocalKeyNostrSigner.prototype.loadFromStorage = async function patched(this: LocalKeyNostrSigner) {
      await loadBarrier;
      return originalLoad.call(this);
    };

    try {
      const pending = ensurePersistedNostrSignerLoaded("user_A");
      await explicitSignOut();
      releaseLoad!();
      expect(await pending).toBe(false);
      expect(getNostrSigner()).toBeNull();

      await signInAs("user_B");
      expect(await ensurePersistedNostrSignerLoaded("user_B")).toBe(false);
      expect(getNostrSigner("user_B")).toBeNull();
    } finally {
      LocalKeyNostrSigner.prototype.loadFromStorage = originalLoad;
    }
  });
});
