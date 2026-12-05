import { EncryptedVaultStorage } from "@/lib/crypto/encrypted-vault-storage";
import { getClientVaultStorage } from "./local-storage";

/** Purge persisted search artifacts when local encryption is enabled. */
export async function prepareLocalVaultEncryptionAtRest(userId: string): Promise<void> {
  const storage = getClientVaultStorage();
  if (!(storage instanceof EncryptedVaultStorage)) return;
  await storage.prepareEncryptionAtRest(userId);
}