import type { EmbeddingBackendId } from "./embeddings";

/** Derived search document for a vault note (not a source of truth for content). */
export interface VaultSearchDocument {
  userId: string;
  path: string;
  title: string | null;
  tags: string[];
  type: string | null;
  /** Lowercased full-text corpus: path, title, tags, headings, and body. */
  corpus: string;
  body: string;
  /** ATX heading titles extracted from the note body. */
  headings: string[];
  wikilinks: string[];
  updatedAt: number;
  wordCount: number;
  /** Fingerprint of canonical markdown used for compare-and-set index writes. */
  contentHash: string;
  /** Incremented on incremental index writes; rebuild writes use 0. */
  indexVersion: number;
  /**
   * Dense (or legacy hash) embedding vector. Omitted when embeddings disabled.
   * See {@link embeddingBackend} — never treat `hash-vector` as neural.
   */
  embedding?: number[];
  /** Backend that produced {@link embedding}. */
  embeddingBackend?: EmbeddingBackendId;
}

export type VaultSearchMode = "fulltext" | "semantic" | "hybrid";

export interface VaultSearchOptions {
  /** Pre-built index; when omitted, search scans storage unless storage exposes an index. */
  index?: VaultSearchIndex;
  /** Boost notes linked to this vault path (graph context). */
  contextPath?: string;
  /** Generate/store embeddings in the index pipeline. Default false. */
  embeddingsEnabled?: boolean;
  /** Epoch ms for recency scoring; defaults to Date.now(). */
  now?: number;
  /**
   * Optional remote embedding runtime (BYOK / OpenAI-compatible endpoint).
   * When present and consented, query-time remote vectors are blended with local
   * hybrid ranking; failures fall back to local-only.
   */
  remoteEmbeddingRuntime?: import("./remote-query-embeddings").RemoteEmbeddingRuntimeOptions | null;
}

export type VaultSearchIndexWriteOutcome = "written" | "skipped";

export interface VaultSearchIndex {
  upsert(doc: VaultSearchDocument): Promise<void>;
  compareAndSetIncremental(doc: VaultSearchDocument): Promise<VaultSearchIndexWriteOutcome>;
  compareAndSetFromRebuild(
    doc: VaultSearchDocument,
    snapshot: {
      contentHash: string;
      updatedAt: number;
      content: string;
      indexVersion: number;
    },
  ): Promise<VaultSearchIndexWriteOutcome>;
  getDocument(userId: string, path: string): Promise<VaultSearchDocument | null>;
  remove(userId: string, path: string): Promise<void>;
  removeAllForUser(userId: string): Promise<void>;
  listForUser(userId: string): Promise<VaultSearchDocument[]>;
  /** True only after a full vault backfill completed (incremental upserts do not set this). */
  isSearchIndexBackfillComplete(userId: string): Promise<boolean>;
  markSearchIndexBackfillComplete(userId: string): Promise<void>;
  clearSearchIndexBackfillComplete(userId: string): Promise<void>;
}

export interface VaultSearchIndexProvider {
  getSearchIndex(): VaultSearchIndex;
}

export function vaultStorageProvidesSearchIndex(
  storage: unknown,
): storage is VaultSearchIndexProvider {
  return (
    typeof storage === "object" &&
    storage !== null &&
    typeof (storage as VaultSearchIndexProvider).getSearchIndex === "function"
  );
}