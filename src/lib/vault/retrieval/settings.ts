export const VAULT_RETRIEVAL_SETTINGS_KEY = "agentmem:vault-retrieval-settings";

export interface VaultRetrievalSettings {
  /** When true, index pipeline stores local feature-hash embeddings. */
  localEmbeddingsEnabled: boolean;
  /** Default search mode for vault UI and agent tools. */
  defaultMode: "fulltext" | "semantic" | "hybrid";
}

export const DEFAULT_VAULT_RETRIEVAL_SETTINGS: VaultRetrievalSettings = {
  localEmbeddingsEnabled: false,
  defaultMode: "fulltext",
};

export function readVaultRetrievalSettings(): VaultRetrievalSettings {
  if (typeof window === "undefined") {
    return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(VAULT_RETRIEVAL_SETTINGS_KEY);
    if (!raw) return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VaultRetrievalSettings>;
    return {
      localEmbeddingsEnabled: Boolean(parsed.localEmbeddingsEnabled),
      defaultMode:
        parsed.defaultMode === "semantic" || parsed.defaultMode === "hybrid"
          ? parsed.defaultMode
          : "fulltext",
    };
  } catch {
    return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
  }
}

export function writeVaultRetrievalSettings(settings: VaultRetrievalSettings): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(VAULT_RETRIEVAL_SETTINGS_KEY, JSON.stringify(settings));
}