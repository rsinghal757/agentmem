/**
 * Wave 3 / P2-1: Accountless local-first onboarding.
 *
 * REPRO: brand-new users were forced through Clerk before any local vault
 * existed — Landing only offered Sign in / Sign up, `/offline` required a
 * previously remembered Clerk user id, and VaultModeProvider had no userId
 * when signed out (vault client threw "Sign in to use the vault.").
 *
 * These regressions lock the intended local-guest path: initialize a guest
 * scope without hosted auth, use IndexedDB with zero hosted calls, keep guest
 * isolated from `::user:<clerkId>`, and adopt guest notes on later sign-in
 * without leaking across accounts.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  clearAccountScope,
  getActiveAccountUserId,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import {
  ACCOUNT_ISOLATED_STORAGE_KEYS,
  scopedStorageKey,
} from "@/lib/account/user-scoped-storage";
import {
  adoptLocalGuestVaultOnSignIn,
  canEnterAccountlessLocalWorkspace,
  ensureLocalGuestVaultUserId,
  isLocalGuestUserId,
  LOCAL_GUEST_USER_ID_PREFIX,
  LOCAL_GUEST_WORKSPACE_CHANGED_EVENT,
  startAccountlessLocalWorkspace,
} from "@/lib/account/local-guest-identity";
import {
  clearRememberedVaultUserId,
  readOfflineVaultUserId,
  rememberVaultUserId,
  setOfflineVaultUserStorageForTests,
} from "@/lib/vault/client/offline-vault-user";
import {
  readVaultPersistenceMode,
  writeVaultPersistenceMode,
} from "@/lib/vault/client/mode";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import {
  vaultClientReadFile,
  vaultClientWriteFile,
} from "@/lib/vault/client/vault-client";
import { RELAY_SETTINGS_STORAGE_KEY } from "@/lib/nostr/relay/relay-settings";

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

describe("P2-1 accountless local-first onboarding", () => {
  const originalFlag = process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT;
  const originalLocalStorage = globalThis.localStorage;
  let ls: ReturnType<typeof memoryStorage>;
  let rememberedLs: ReturnType<typeof memoryStorage>;
  let vault: IndexedDbVaultStorage;
  let hostedCalls: Array<{ url: string; method: string }>;

  beforeEach(async () => {
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "true";
    await resetAccountScopeForTests();
    ls = memoryStorage();
    rememberedLs = memoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: ls,
    });
    setAccountScopeStorageForTests(ls);
    setOfflineVaultUserStorageForTests(rememberedLs);
    clearRememberedVaultUserId();
    writeVaultPersistenceMode("hosted");
    vault = new IndexedDbVaultStorage(indexedDB, `p21-guest-${randomUUID()}`);
    setClientVaultStorage(vault);
    hostedCalls = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      hostedCalls.push({
        url: String(input),
        method: init?.method ?? "GET",
      });
      return new Response(JSON.stringify({ error: "hosted must not be called" }), {
        status: 500,
      });
    }) as typeof fetch;
    (globalThis as { __p21_original_fetch?: typeof fetch }).__p21_original_fetch =
      originalFetch;
  });

  afterEach(async () => {
    const originalFetch = (globalThis as { __p21_original_fetch?: typeof fetch })
      .__p21_original_fetch;
    if (originalFetch) {
      globalThis.fetch = originalFetch;
      delete (globalThis as { __p21_original_fetch?: typeof fetch }).__p21_original_fetch;
    }
    setClientVaultStorage(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    clearRememberedVaultUserId();
    setOfflineVaultUserStorageForTests(null);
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

  test("REPRO/regression: guest user ids are namespaced and distinct from Clerk ids", () => {
    expect(isLocalGuestUserId("user_2abcClerk")).toBe(false);
    expect(isLocalGuestUserId(`${LOCAL_GUEST_USER_ID_PREFIX}${randomUUID()}`)).toBe(true);
    expect(isLocalGuestUserId("")).toBe(false);
  });

  test("REPRO/regression: without a remembered id, accountless workspace is not ready until start", () => {
    expect(readOfflineVaultUserId()).toBeNull();
    expect(
      canEnterAccountlessLocalWorkspace({
        localVaultEnabled: true,
        rememberedUserId: null,
      }),
    ).toBe(false);
  });

  test("REPRO/regression: startAccountlessLocalWorkspace creates guest scope, local mode, zero hosted calls", async () => {
    expect(readOfflineVaultUserId()).toBeNull();
    expect(getActiveAccountUserId()).toBeNull();

    const started = await startAccountlessLocalWorkspace();
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    expect(isLocalGuestUserId(started.userId)).toBe(true);
    expect(readOfflineVaultUserId()).toBe(started.userId);
    expect(getActiveAccountUserId()).toBe(started.userId);
    expect(readVaultPersistenceMode()).toBe("local");
    expect(
      canEnterAccountlessLocalWorkspace({
        localVaultEnabled: true,
        rememberedUserId: readOfflineVaultUserId(),
      }),
    ).toBe(true);

    await vaultClientWriteFile("local", started.userId, "inbox/first.md", "# Hello local");
    const read = await vaultClientReadFile("local", started.userId, "inbox/first.md");
    expect(read.content).toBe("# Hello local");
    expect(hostedCalls).toEqual([]);

    // Create → edit → "reload" (re-read via local IndexedDB path) with zero hosted calls.
    await vaultClientWriteFile(
      "local",
      started.userId,
      "inbox/first.md",
      "# Hello local\n\nEdited offline.",
    );
    const edited = await vaultClientReadFile("local", started.userId, "inbox/first.md");
    expect(edited.content).toBe("# Hello local\n\nEdited offline.");
    // Simulate reload: new local client read under the same guest id.
    const afterReload = await vaultClientReadFile(
      "local",
      ensureLocalGuestVaultUserId(),
      "inbox/first.md",
    );
    expect(afterReload.content).toBe("# Hello local\n\nEdited offline.");
    expect(hostedCalls).toEqual([]);

    // Guest settings live under ::user:<guestId>, never unscoped / Clerk.
    const guestDriver = getAccountScopedStorageDriver(started.userId)!;
    guestDriver.setItem(
      RELAY_SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 1, syncEnabled: false, relayUrls: [] }),
    );
    expect(ls.getItem(RELAY_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(scopedStorageKey(RELAY_SETTINGS_STORAGE_KEY, started.userId))).not.toBeNull();
  });

  test("REPRO/regression: ensureLocalGuestVaultUserId is stable across reloads (same storage)", () => {
    const first = ensureLocalGuestVaultUserId();
    const second = ensureLocalGuestVaultUserId();
    expect(first).toBe(second);
    expect(isLocalGuestUserId(first)).toBe(true);
  });

  test("REPRO/regression: ensure does not overwrite an existing remembered non-guest id", () => {
    rememberVaultUserId("user_already_signed_in_once");
    expect(ensureLocalGuestVaultUserId()).toBe("user_already_signed_in_once");
    expect(isLocalGuestUserId(ensureLocalGuestVaultUserId())).toBe(false);
  });

  test("REPRO/regression: feature flag off refuses accountless start", async () => {
    process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT = "false";
    const started = await startAccountlessLocalWorkspace();
    expect(started.ok).toBe(false);
    expect(readOfflineVaultUserId()).toBeNull();
    expect(hostedCalls).toEqual([]);
  });

  test("REPRO/regression: guest vault stays isolated from Clerk user scope", async () => {
    const guest = ensureLocalGuestVaultUserId();
    await bindAccountScope({ userId: guest, rememberedUserId: guest });
    await vault.write(guest, "private.md", "guest secret");
    const guestDriver = getAccountScopedStorageDriver(guest)!;
    guestDriver.setItem(RELAY_SETTINGS_STORAGE_KEY, JSON.stringify({
      version: 1,
      syncEnabled: true,
      relayUrls: ["wss://guest-only.example"],
    }));

    const clerkId = "user_clerk_A";
    await clearAccountScope({ reason: "sign_out" });
    // Simulate a different account binding without adopting guest leftovers.
    await bindAccountScope({ userId: clerkId, rememberedUserId: null });

    expect(await vault.read(clerkId, "private.md")).toBeNull();
    expect(await vault.read(guest, "private.md")).toBe("guest secret");
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(clerkDriver.getItem(RELAY_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(ls.getItem(scopedStorageKey(RELAY_SETTINGS_STORAGE_KEY, guest))).toContain(
      "guest-only",
    );
  });

  test("REPRO/regression: signing in adopts guest notes + scoped keys into Clerk user without leaking to B", async () => {
    const guest = ensureLocalGuestVaultUserId();
    await bindAccountScope({ userId: guest, rememberedUserId: guest });
    writeVaultPersistenceMode("local");
    await vault.write(guest, "keep/me.md", "precious guest note");
    const guestDriver = getAccountScopedStorageDriver(guest)!;
    guestDriver.setItem(
      RELAY_SETTINGS_STORAGE_KEY,
      JSON.stringify({ version: 1, syncEnabled: false, relayUrls: ["wss://from-guest.example"] }),
    );

    const clerkA = "user_clerk_A";
    const adopted = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guest,
      clerkUserId: clerkA,
      storage: vault,
      baseStorage: ls,
    });
    expect(adopted.notesImported).toBe(1);
    expect(await vault.read(clerkA, "keep/me.md")).toBe("precious guest note");
    // Guest plaintext remains until explicit purge; isolation is by active scope.
    expect(await vault.read(guest, "keep/me.md")).toBe("precious guest note");

    for (const key of ACCOUNT_ISOLATED_STORAGE_KEYS) {
      if (key === RELAY_SETTINGS_STORAGE_KEY) {
        expect(ls.getItem(scopedStorageKey(key, clerkA))).toContain("from-guest");
      }
    }

    rememberVaultUserId(clerkA);
    await bindAccountScope({ userId: clerkA, rememberedUserId: clerkA });
    expect(readOfflineVaultUserId()).toBe(clerkA);
    expect(isLocalGuestUserId(readOfflineVaultUserId()!)).toBe(false);

    await clearAccountScope({ reason: "sign_out" });
    clearRememberedVaultUserId();
    const clerkB = "user_clerk_B";
    await bindAccountScope({ userId: clerkB, rememberedUserId: null });
    expect(await vault.read(clerkB, "keep/me.md")).toBeNull();
    expect(getAccountScopedStorageDriver(clerkB)!.getItem(RELAY_SETTINGS_STORAGE_KEY)).toBeNull();
  });

  test("REPRO/regression: local-guest workspace changed event name is stable for UI", () => {
    expect(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT).toBe("agentmem:local-guest-changed");
  });
});
