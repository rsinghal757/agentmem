import type { WrappedVaultKeyRecordV1 } from "./vault-key";
import { parseWrappedVaultKeyRecord } from "./vault-key";

export const WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY = "0xmem.vault.wrapped-key-pending";
export const VAULT_KEY_ROTATION_STATE_KEY = "0xmem.vault.rotation-state";

export type VaultRotationStateV1 = {
  version: 1;
  previousKeyId: string;
  newKeyId: string;
  startedAt: string;
};

type Driver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export function readPendingWrappedVaultKey(driver: Driver): WrappedVaultKeyRecordV1 | null {
  const raw = driver.getItem(WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY);
  if (!raw) return null;
  return parseWrappedVaultKeyRecord(raw);
}

export function writePendingWrappedVaultKey(
  driver: Driver,
  record: WrappedVaultKeyRecordV1,
): void {
  driver.setItem(WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY, JSON.stringify(record));
}

export function clearPendingWrappedVaultKey(driver: Driver): void {
  driver.removeItem(WRAPPED_VAULT_KEY_PENDING_STORAGE_KEY);
}

export function readVaultRotationState(driver: Driver): VaultRotationStateV1 | null {
  const raw = driver.getItem(VAULT_KEY_ROTATION_STATE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VaultRotationStateV1;
    if (parsed.version !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeVaultRotationState(driver: Driver, state: VaultRotationStateV1): void {
  driver.setItem(VAULT_KEY_ROTATION_STATE_KEY, JSON.stringify(state));
}

export function clearVaultRotationState(driver: Driver): void {
  driver.removeItem(VAULT_KEY_ROTATION_STATE_KEY);
}

export function clearVaultRotationArtifacts(driver: Driver): void {
  clearPendingWrappedVaultKey(driver);
  clearVaultRotationState(driver);
}