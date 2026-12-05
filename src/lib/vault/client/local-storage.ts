import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import type { VaultStorage } from "@/types/vault";
import { RelayOutboxVaultStorage } from "./relay-outbox-vault-storage";
import { unwrapVaultStorageChain } from "./vault-storage-unwrap";

let innerVaultStorage: IndexedDbVaultStorage | null = null;
let clientVaultStorage: VaultStorage | null = null;

function buildClientVaultStorage(): VaultStorage {
  if (!innerVaultStorage) {
    innerVaultStorage = new IndexedDbVaultStorage();
  }
  const session = getVaultKeySession();
  const encrypted = new EncryptedVaultStorage(
    innerVaultStorage,
    buildVaultCryptoAccess(session),
  );
  return new RelayOutboxVaultStorage(encrypted);
}

/** Process-wide browser IndexedDB vault (one per tab) with optional encryption decorator. */
export function getClientVaultStorage(): VaultStorage {
  if (!clientVaultStorage) {
    clientVaultStorage = buildClientVaultStorage();
  }
  return clientVaultStorage;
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