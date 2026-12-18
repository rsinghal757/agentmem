/**
 * Per-account localStorage namespacing for Nostr signer, vault keys, relay
 * preferences, and sync consent. Logical keys stay stable; the driver remaps
 * them to `logicalKey::user:<userId>` so Account B never reads Account A's
 * records on the same browser profile.
 */

export type StorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export const ACCOUNT_SCOPED_KEY_SUFFIX = "::user:";

/** Logical keys that must never be shared across accounts. */
export const ACCOUNT_ISOLATED_STORAGE_KEYS = [
  "0xmem.nostr.local-secret",
  "0xmem.nostr.relay-settings.v1",
  "0xmem.offline.vaultId",
  "0xmem.vault.wrapped-key",
  "0xmem.vault.encryption-enabled",
  "0xmem.vault.wrapped-key-pending",
  "0xmem.vault.rotation-state",
  "0xmem.inference.byok.v1",
  "0xmem.inference.mode.v1",
  "0xmem.inference.provider-consents.v1",
  "0xmem.inference.preferences.v1",
  "0xmem.agent.settings.v1",
] as const;

export type AccountIsolatedStorageKey = (typeof ACCOUNT_ISOLATED_STORAGE_KEYS)[number];

export function scopedStorageKey(logicalKey: string, userId: string): string {
  if (!userId) {
    throw new Error("account_scoped_storage_requires_user_id");
  }
  return `${logicalKey}${ACCOUNT_SCOPED_KEY_SUFFIX}${userId}`;
}

export function orphanedStorageKey(logicalKey: string): string {
  return `${logicalKey}::orphaned`;
}

export function createUserScopedStorageDriver(
  base: StorageDriver,
  userId: string,
): StorageDriver {
  if (!userId) {
    throw new Error("account_scoped_storage_requires_user_id");
  }
  return {
    getItem(key: string): string | null {
      return base.getItem(scopedStorageKey(key, userId));
    },
    setItem(key: string, value: string): void {
      base.setItem(scopedStorageKey(key, userId), value);
    },
    removeItem(key: string): void {
      base.removeItem(scopedStorageKey(key, userId));
    },
  };
}

/**
 * One-way adoption of legacy unscoped keys into `userId`'s namespace.
 * Only migrates when the scoped slot is empty. Always removes the unscoped
 * key afterward so a later account cannot inherit it.
 */
export function migrateLegacyUnscopedKeysToUser(
  base: StorageDriver,
  userId: string,
  keys: readonly string[] = ACCOUNT_ISOLATED_STORAGE_KEYS,
): { migrated: string[]; removed: string[] } {
  const migrated: string[] = [];
  const removed: string[] = [];
  for (const logicalKey of keys) {
    const legacy = base.getItem(logicalKey);
    if (legacy == null) continue;
    const scoped = scopedStorageKey(logicalKey, userId);
    if (base.getItem(scoped) == null) {
      base.setItem(scoped, legacy);
      migrated.push(logicalKey);
    }
    base.removeItem(logicalKey);
    removed.push(logicalKey);
  }
  return { migrated, removed };
}

/**
 * Quarantine unscoped keys without attaching them to any account.
 * Prevents first-signer-after-upgrade from inheriting another user's material.
 */
export function quarantineLegacyUnscopedKeys(
  base: StorageDriver,
  keys: readonly string[] = ACCOUNT_ISOLATED_STORAGE_KEYS,
): string[] {
  const quarantined: string[] = [];
  for (const logicalKey of keys) {
    const legacy = base.getItem(logicalKey);
    if (legacy == null) continue;
    const orphan = orphanedStorageKey(logicalKey);
    if (base.getItem(orphan) == null) {
      base.setItem(orphan, legacy);
    }
    base.removeItem(logicalKey);
    quarantined.push(logicalKey);
  }
  return quarantined;
}
