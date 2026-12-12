/**
 * Active account scope for browser runtime. Tracks the signed-in userId and
 * runs registered teardown callbacks on sign-out / account switch so in-memory
 * Nostr signers, vault key sessions, sync publishers, and runtime snapshots
 * cannot leak to the next account.
 */

import {
  createUserScopedStorageDriver,
  migrateLegacyUnscopedKeysToUser,
  quarantineLegacyUnscopedKeys,
  type StorageDriver,
} from "./user-scoped-storage";

export type AccountTeardownReason = "sign_out" | "account_switch" | "test_reset";

export type AccountTeardownFn = (details: {
  previousUserId: string | null;
  nextUserId: string | null;
  reason: AccountTeardownReason;
}) => void | Promise<void>;

let activeUserId: string | null = null;
const teardownFns = new Set<AccountTeardownFn>();
const accountChangeListeners = new Set<(userId: string | null) => void>();
let teardownInFlight: Promise<void> | null = null;
/** Test-only override so suites can avoid clobbering globalThis.localStorage. */
let storageOverrideForTests: StorageDriver | null = null;

function resolveBaseStorage(): StorageDriver | null {
  if (storageOverrideForTests) return storageOverrideForTests;
  if (typeof globalThis.localStorage === "undefined") return null;
  return globalThis.localStorage;
}

function emitAccountChange(userId: string | null): void {
  for (const listener of accountChangeListeners) {
    listener(userId);
  }
}

/** Prefer this in unit tests instead of replacing `globalThis.localStorage`. */
export function setAccountScopeStorageForTests(driver: StorageDriver | null): void {
  storageOverrideForTests = driver;
}

export function getActiveAccountUserId(): string | null {
  return activeUserId;
}

/** Subscribe to active account id changes (bind / clear). */
export function subscribeActiveAccountUserId(
  listener: (userId: string | null) => void,
): () => void {
  accountChangeListeners.add(listener);
  return () => accountChangeListeners.delete(listener);
}

export function registerAccountTeardown(fn: AccountTeardownFn): () => void {
  teardownFns.add(fn);
  return () => teardownFns.delete(fn);
}

async function runTeardownCallbacks(details: {
  previousUserId: string | null;
  nextUserId: string | null;
  reason: AccountTeardownReason;
}): Promise<void> {
  const tasks = [...teardownFns].map((fn) => Promise.resolve(fn(details)));
  await Promise.all(tasks);
}

/**
 * Adopt legacy unscoped keys for `userId` when they still belong to that user
 * (remembered offline id matches). Otherwise quarantine so nobody inherits them.
 */
export function adoptOrQuarantineLegacyAccountKeys(input: {
  userId: string;
  rememberedUserId?: string | null;
  base?: StorageDriver | null;
}): void {
  const base = input.base ?? resolveBaseStorage();
  if (!base) return;
  const remembered = input.rememberedUserId;
  if (remembered === input.userId) {
    migrateLegacyUnscopedKeysToUser(base, input.userId);
    return;
  }
  quarantineLegacyUnscopedKeys(base);
}

/** Scoped driver for a user over the shared browser storage. */
export function getAccountScopedStorageDriver(
  userId: string,
  base?: StorageDriver | null,
): StorageDriver | null {
  const storage = base ?? resolveBaseStorage();
  if (!storage || !userId) return null;
  return createUserScopedStorageDriver(storage, userId);
}

/**
 * Scoped driver for the active account. Returns null when signed out so
 * callers cannot accidentally read unscoped legacy keys.
 */
export function getActiveAccountStorageDriver(
  base?: StorageDriver | null,
): StorageDriver | null {
  if (!activeUserId) return null;
  return getAccountScopedStorageDriver(activeUserId, base);
}

/**
 * Bind the runtime to `userId`. Tears down the previous account first when the
 * id changes. Migrates legacy unscoped keys only when they belong to this user.
 */
export async function bindAccountScope(input: {
  userId: string;
  rememberedUserId?: string | null;
  reason?: AccountTeardownReason;
}): Promise<void> {
  const nextUserId = input.userId;
  if (!nextUserId) {
    throw new Error("account_scope_requires_user_id");
  }
  if (activeUserId === nextUserId) {
    adoptOrQuarantineLegacyAccountKeys({
      userId: nextUserId,
      rememberedUserId: input.rememberedUserId ?? nextUserId,
    });
    return;
  }

  const previousUserId = activeUserId;
  const reason: AccountTeardownReason = input.reason ?? "account_switch";

  if (previousUserId) {
    const base = resolveBaseStorage();
    if (base) {
      migrateLegacyUnscopedKeysToUser(base, previousUserId);
    }
  }

  await runAccountTeardown({
    previousUserId,
    nextUserId,
    reason,
  });

  // Prefer an explicit remembered id; otherwise only the previous in-memory
  // account may adopt leftovers (never the newly signing-in user by default).
  const adoptAs = input.rememberedUserId ?? previousUserId;
  adoptOrQuarantineLegacyAccountKeys({
    userId: nextUserId,
    rememberedUserId: adoptAs === nextUserId ? nextUserId : adoptAs,
  });
  activeUserId = nextUserId;
  emitAccountChange(activeUserId);
}

/** Clear active account (sign-out). Migrates any remaining unscoped keys to the leaving user. */
export async function clearAccountScope(input?: {
  reason?: AccountTeardownReason;
  previousUserId?: string | null;
}): Promise<void> {
  const previousUserId = input?.previousUserId ?? activeUserId;
  if (previousUserId) {
    const base = resolveBaseStorage();
    if (base) {
      migrateLegacyUnscopedKeysToUser(base, previousUserId);
    }
  }
  await runAccountTeardown({
    previousUserId,
    nextUserId: null,
    reason: input?.reason ?? "sign_out",
  });
  activeUserId = null;
  emitAccountChange(null);
}

export async function runAccountTeardown(details: {
  previousUserId: string | null;
  nextUserId: string | null;
  reason: AccountTeardownReason;
}): Promise<void> {
  if (teardownInFlight) {
    await teardownInFlight;
  }
  teardownInFlight = runTeardownCallbacks(details).finally(() => {
    teardownInFlight = null;
  });
  await teardownInFlight;
}

/** Test helper — drop scope without migration side-effects. */
export async function resetAccountScopeForTests(): Promise<void> {
  await runAccountTeardown({
    previousUserId: activeUserId,
    nextUserId: null,
    reason: "test_reset",
  });
  activeUserId = null;
  emitAccountChange(null);
}
