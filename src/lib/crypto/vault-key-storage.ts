import {
  VAULT_ENCRYPTION_ENABLED_KEY,
  WRAPPED_VAULT_KEY_STORAGE_KEY,
} from "./constants";
import {
  parseWrappedVaultKeyRecord,
  type WrappedVaultKeyRecordV1,
} from "./vault-key";

export type VaultKeyStorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function readWrappedVaultKey(
  driver: VaultKeyStorageDriver,
): WrappedVaultKeyRecordV1 | null {
  const raw = driver.getItem(WRAPPED_VAULT_KEY_STORAGE_KEY);
  if (!raw) return null;
  return parseWrappedVaultKeyRecord(raw);
}

export function writeWrappedVaultKey(
  driver: VaultKeyStorageDriver,
  record: WrappedVaultKeyRecordV1,
): void {
  driver.setItem(WRAPPED_VAULT_KEY_STORAGE_KEY, JSON.stringify(record));
}

export function clearWrappedVaultKey(driver: VaultKeyStorageDriver): void {
  driver.removeItem(WRAPPED_VAULT_KEY_STORAGE_KEY);
}

export function readVaultEncryptionEnabled(driver: VaultKeyStorageDriver): boolean {
  return driver.getItem(VAULT_ENCRYPTION_ENABLED_KEY) === "1";
}

export function writeVaultEncryptionEnabled(
  driver: VaultKeyStorageDriver,
  enabled: boolean,
): void {
  if (enabled) {
    driver.setItem(VAULT_ENCRYPTION_ENABLED_KEY, "1");
  } else {
    driver.removeItem(VAULT_ENCRYPTION_ENABLED_KEY);
  }
}

export function exportWrappedVaultKeyJson(driver: VaultKeyStorageDriver): string | null {
  const record = readWrappedVaultKey(driver);
  if (!record) return null;
  return JSON.stringify(record, null, 2);
}