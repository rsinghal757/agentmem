import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";

let clientVaultStorage: IndexedDbVaultStorage | null = null;

/** Process-wide browser IndexedDB vault (one per tab). */
export function getClientVaultStorage(): IndexedDbVaultStorage {
  if (!clientVaultStorage) {
    clientVaultStorage = new IndexedDbVaultStorage();
  }
  return clientVaultStorage;
}

/** Test hook to replace the browser storage singleton. */
export function setClientVaultStorage(storage: IndexedDbVaultStorage | null): void {
  clientVaultStorage = storage;
}