import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import type { VaultStorage } from "@/types/vault";
import { getClientVaultStorage } from "./local-storage";

type StorageWithUnderlying = VaultStorage & {
  getUnderlyingStorage?: () => VaultStorage;
};

function walkToEncryptedLayer(storage: VaultStorage): EncryptedVaultStorage | null {
  let current: VaultStorage = storage;
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = current as EncryptedVaultStorage;
    if (typeof candidate.prepareEncryptionAtRest === "function") {
      return candidate;
    }
    const next = (current as StorageWithUnderlying).getUnderlyingStorage?.();
    if (!next || next === current) break;
    current = next;
  }
  return null;
}

/** Purge persisted search artifacts when local encryption is enabled. */
export async function prepareLocalVaultEncryptionAtRest(userId: string): Promise<void> {
  const encrypted = walkToEncryptedLayer(getClientVaultStorage());
  if (!encrypted) return;
  await encrypted.prepareEncryptionAtRest(userId);
}