import type { EmbeddingBackendId } from "./embeddings";
import { DEFAULT_EMBEDDING_BACKEND } from "./embeddings";

export const VAULT_RETRIEVAL_SETTINGS_KEY = "agentmem:vault-retrieval-settings";

export interface VaultRemoteEmbeddingSettings {
  /** OpenAI-compatible embeddings endpoint (e.g. https://api.openai.com/v1/embeddings). */
  endpoint: string;
  model?: string;
  /**
   * ISO timestamp when the user explicitly consented to send note bodies to the
   * configured remote endpoint. Null / missing = fail closed (no remote calls).
   */
  consentGrantedAt: string | null;
}

export interface VaultRetrievalSettings {
  /** When true, index pipeline stores local (or consented remote) embeddings. */
  localEmbeddingsEnabled: boolean;
  /** Default search mode for vault UI and agent tools. */
  defaultMode: "fulltext" | "semantic" | "hybrid";
  /**
   * Embedding backend. Defaults to offline `local-dense`.
   * `hash-vector` is legacy bag-of-words hashing and is NOT semantic.
   * `remote-openai-compatible` requires {@link remoteEmbeddings}.consentGrantedAt.
   */
  embeddingBackend: EmbeddingBackendId;
  remoteEmbeddings: VaultRemoteEmbeddingSettings | null;
}

export const DEFAULT_VAULT_RETRIEVAL_SETTINGS: VaultRetrievalSettings = {
  localEmbeddingsEnabled: false,
  defaultMode: "fulltext",
  embeddingBackend: DEFAULT_EMBEDDING_BACKEND,
  remoteEmbeddings: null,
};

function parseBackend(value: unknown): EmbeddingBackendId {
  if (
    value === "hash-vector" ||
    value === "local-dense" ||
    value === "remote-openai-compatible"
  ) {
    return value;
  }
  return DEFAULT_EMBEDDING_BACKEND;
}

export function readVaultRetrievalSettings(): VaultRetrievalSettings {
  if (typeof window === "undefined") {
    return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(VAULT_RETRIEVAL_SETTINGS_KEY);
    if (!raw) return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<VaultRetrievalSettings>;
    const remote = parsed.remoteEmbeddings;
    return {
      localEmbeddingsEnabled: Boolean(parsed.localEmbeddingsEnabled),
      defaultMode:
        parsed.defaultMode === "semantic" || parsed.defaultMode === "hybrid"
          ? parsed.defaultMode
          : "fulltext",
      embeddingBackend: parseBackend(parsed.embeddingBackend),
      remoteEmbeddings:
        remote && typeof remote.endpoint === "string"
          ? {
              endpoint: remote.endpoint,
              model: typeof remote.model === "string" ? remote.model : undefined,
              consentGrantedAt:
                typeof remote.consentGrantedAt === "string"
                  ? remote.consentGrantedAt
                  : null,
            }
          : null,
    };
  } catch {
    return DEFAULT_VAULT_RETRIEVAL_SETTINGS;
  }
}

export function writeVaultRetrievalSettings(settings: VaultRetrievalSettings): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(VAULT_RETRIEVAL_SETTINGS_KEY, JSON.stringify(settings));
}

/**
 * Whether remote note-body embedding calls are allowed under current settings.
 * Fail closed: missing consent or non-remote backend ⇒ false.
 */
export function isRemoteEmbeddingConsentGranted(
  settings: VaultRetrievalSettings = readVaultRetrievalSettings(),
): boolean {
  if (settings.embeddingBackend !== "remote-openai-compatible") return false;
  return Boolean(settings.remoteEmbeddings?.consentGrantedAt);
}
