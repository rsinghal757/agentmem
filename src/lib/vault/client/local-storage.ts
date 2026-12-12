import {
  EncryptedVaultStorage,
  type VaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import { accountHasLocalEncryptionBinding } from "@/lib/crypto/offline-encryption-binding";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import type { VaultStorage } from "@/types/vault";
import { RelayOutboxVaultStorage } from "./relay-outbox-vault-storage";
import { unwrapVaultStorageChain } from "./vault-storage-unwrap";

let innerVaultStorage: IndexedDbVaultStorage | null = null;
let clientVaultStorage: VaultStorage | null = null;

/**
 * Always resolve crypto through the current account's vault session so an
 * account switch cannot leave the decorator closed over a previous session.
 */
function liveVaultCryptoAccess(): VaultCryptoAccess {
  return {
    encryptionEnabled: () => getVaultKeySession().isEncryptionEnabled(),
    getUnlockedSession: () => getVaultKeySession().getUnlocked(),
    getCryptoEpoch: () => getVaultKeySession().getCryptoEpoch(),
    accountEncryptionBound: (userId: string) =>
      accountHasLocalEncryptionBinding(userId),
  };
}

function buildClientVaultStorage(): VaultStorage {
  if (!innerVaultStorage) {
    innerVaultStorage = new IndexedDbVaultStorage();
  }
  const encrypted = new EncryptedVaultStorage(innerVaultStorage, liveVaultCryptoAccess());
  return new RelayOutboxVaultStorage(encrypted);
}

/** Process-wide browser IndexedDB vault (one per tab) with optional encryption decorator. */
export function getClientVaultStorage(): VaultStorage {
  if (!clientVaultStorage) {
    clientVaultStorage = buildClientVaultStorage();
  }
  return clientVaultStorage;
}

/** Drop the decorator stack on account teardown so the next caller rebuilds it. */
export function invalidateClientVaultStorageForAccountTeardown(): void {
  clientVaultStorage = null;
}

/** Raw IndexedDB storage without encryption decorator (rotation / tests). */
export function getInnerClientVaultStorage(): IndexedDbVaultStorage {
  if (!innerVaultStorage) {
    innerVaultStorage = new IndexedDbVaultStorage();
  }
  return innerVaultStorage;
}

/** Test hook to replace the browser storage singleton. */
export function setClientVaultStorage(storage: VaultStorage | null): void {
  clientVaultStorage = storage;
  if (storage instanceof IndexedDbVaultStorage) {
    innerVaultStorage = storage;
  } else if (storage instanceof EncryptedVaultStorage) {
    const underlying = storage.getUnderlyingStorage();
    if (underlying instanceof IndexedDbVaultStorage) {
      innerVaultStorage = underlying;
    }
  } else if (storage instanceof RelayOutboxVaultStorage) {
    const leaf = unwrapVaultStorageChain(storage);
    if (leaf instanceof IndexedDbVaultStorage) {
      innerVaultStorage = leaf;
    }
  }
}