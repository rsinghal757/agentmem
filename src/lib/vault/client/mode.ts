export const VAULT_PERSISTENCE_MODE_KEY = "agentmem:vault-persistence-mode";

export type VaultPersistenceMode = "hosted" | "local";

function persistenceStorage(): Storage | null {
  if (typeof globalThis === "undefined") {
    return null;
  }
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readVaultPersistenceMode(): VaultPersistenceMode {
  const storage = persistenceStorage();
  if (!storage) {
    return "hosted";
  }
  const stored = storage.getItem(VAULT_PERSISTENCE_MODE_KEY);
  return stored === "local" ? "local" : "hosted";
}

export function writeVaultPersistenceMode(mode: VaultPersistenceMode): void {
  persistenceStorage()?.setItem(VAULT_PERSISTENCE_MODE_KEY, mode);
}

export function vaultModeLabel(mode: VaultPersistenceMode): string {
  return mode === "local" ? "Local vault" : "Hosted vault";
}