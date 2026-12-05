import type { VaultStorage } from "@/types/vault";
import { DatabaseVaultStorage } from "./database-storage";
import { EncryptionPolicyVaultStorage } from "./server/encryption-policy-storage";

let defaultVaultStorage: VaultStorage | null = null;

/** Default vault storage (PostgreSQL). Injectable for tests via {@link setVaultStorage}. */
/** Raw PostgreSQL vault storage (ciphertext reads for hosted API). */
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

/** Policy-enforcing storage for server mutations and agent tools (per user). */
export function getPolicyVaultStorage(userId: string): EncryptionPolicyVaultStorage {
  return new EncryptionPolicyVaultStorage(getVaultStorage(), userId);
}