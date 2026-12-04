import type { VaultStorage } from "@/types/vault";
import { DatabaseVaultStorage } from "./database-storage";

let defaultVaultStorage: VaultStorage | null = null;

/** Default vault storage (PostgreSQL). Injectable for tests via {@link setVaultStorage}. */
export function getVaultStorage(): VaultStorage {
  if (!defaultVaultStorage) {
    defaultVaultStorage = new DatabaseVaultStorage();
  }
  return defaultVaultStorage;
}

/** Replace the process-wide vault storage instance (tests only). */
export function setVaultStorage(storage: VaultStorage | null): void {
  defaultVaultStorage = storage;
}