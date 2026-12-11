import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import type { VaultStorage } from "@/types/vault";

type StorageWithUnderlying = VaultStorage & {
  getUnderlyingStorage?: () => VaultStorage;
};

/** Walk decorator chain to the raw storage leaf (including CAS / ciphertext capabilities). */
export function unwrapVaultStorageChain(storage: VaultStorage): VaultStorage {
  let current: VaultStorage = storage;
  for (let depth = 0; depth < 8; depth += 1) {
    const next = (current as StorageWithUnderlying).getUnderlyingStorage?.();
    if (!next || next === current) break;
    current = next;
  }
  return current;
}

export function findEncryptedVaultStorage(storage: VaultStorage): EncryptedVaultStorage | null {
  let current: VaultStorage = storage;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = current as EncryptedVaultStorage;
    if (typeof candidate.prepareEncryptionAtRest === "function") {
      return candidate;
    }
    const next: VaultStorage | undefined = (current as StorageWithUnderlying).getUnderlyingStorage?.();
    if (!next || next === current) break;
    current = next;
  }
  return null;
}