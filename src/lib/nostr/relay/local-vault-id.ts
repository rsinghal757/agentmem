export const OFFLINE_VAULT_ID_KEY = "0xmem.offline.vaultId";

export type VaultIdDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

export function ensureLocalVaultId(driver: VaultIdDriver): string {
  const existing = driver.getItem(OFFLINE_VAULT_ID_KEY);
  if (existing) return existing;
  const created = crypto.randomUUID();
  driver.setItem(OFFLINE_VAULT_ID_KEY, created);
  return created;
}

export function readLocalVaultId(driver: VaultIdDriver): string | null {
  return driver.getItem(OFFLINE_VAULT_ID_KEY);
}