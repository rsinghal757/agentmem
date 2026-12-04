export const VAULT_PERSISTENCE_MODE_KEY = "agentmem:vault-persistence-mode";

export type VaultPersistenceMode = "hosted" | "local";

/** Build-time gate: local vault UI and IndexedDB routing (off in production by default). */
export function isLocalVaultFeatureEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_LOCAL_VAULT === "true";
}

/** Shown when local vault is active — agent tools run in the browser against IndexedDB. */
export const LOCAL_VAULT_AGENT_NOTICE =
  "Agent vault tools run locally in this browser. Chat edits apply to your on-screen local vault; remote inference still sends tool outputs to the model.";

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
  if (!isLocalVaultFeatureEnabled()) {
    return "hosted";
  }
  const storage = persistenceStorage();
  if (!storage) {
    return "hosted";
  }
  const stored = storage.getItem(VAULT_PERSISTENCE_MODE_KEY);
  return stored === "local" ? "local" : "hosted";
}

export function writeVaultPersistenceMode(mode: VaultPersistenceMode): void {
  if (!isLocalVaultFeatureEnabled()) {
    return;
  }
  persistenceStorage()?.setItem(VAULT_PERSISTENCE_MODE_KEY, mode);
}

export function vaultModeLabel(mode: VaultPersistenceMode): string {
  return mode === "local" ? "Local vault" : "Hosted vault";
}