import type { SyncApplyResult } from "@/lib/vault/sync-apply-cas";

/** Frontmatter metadata for a vault note */
export interface FrontMatter {
  title: string;
  created: string;
  updated: string;
  tags: string[];
  type: NoteType;
  links?: string[];
  confidence?: "high" | "medium" | "low";
  "auto-maintained"?: boolean;
}

/** Allowed note types in the vault */
export type NoteType =
  | "concept"
  | "person"
  | "project"
  | "decision"
  | "daily"
  | "fleeting"
  | "reference"
  | "core-memory";

/** A parsed vault note with content and metadata */
export interface VaultNote {
  path: string;
  content: string;
  frontmatter: FrontMatter;
  body: string; // content without frontmatter
  wikilinks: string[];
}

/** Immutable note identity (path is the user-facing location). */
export interface NoteHead {
  userId: string;
  noteId: string;
  path: string;
  currentRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
  deleted?: boolean;
}

export type RevisionOperation = "create" | "update" | "delete" | "move" | "merge";

/** One immutable revision in a note's DAG (linear chain for MVP). */
export interface NoteRevision {
  revisionId: string;
  noteId: string;
  parentRevisionIds: string[];
  operation: RevisionOperation;
  markdown: string;
  path: string;
  timestamp: number;
  schemaVersion: number;
  meta?: Record<string, unknown>;
}

/** A vault file entry (from the index/database) */
export interface VaultFile {
  id: string;
  userId: string;
  path: string;
  title: string | null;
  tags: string[];
  type: string | null;
  wikilinkTargets: string[];
  wordCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** Graph node for D3 visualization */
export interface GraphNode {
  /** Stable note id (UUID). */
  id: string;
  /** Current vault path for navigation and wikilink resolution. */
  path: string;
  title: string | null;
  type: string | null;
  tags: string[];
  /** Parent folder path (empty string for vault-root notes). */
  folder: string;
  backlinks: number;
}

/** How a graph edge was derived from vault content. */
export type GraphEdgeKind = "wikilink" | "markdown";

/** Graph edge for D3 visualization */
export interface GraphEdge {
  source: string;
  target: string;
  kind?: GraphEdgeKind;
}

/** Full graph data for the vault */
export interface VaultGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Which embedding backend produced semantic signals for a search hit. */
export type VaultRetrievalEmbeddingBackend =
  | "hash-vector"
  | "local-dense"
  | "remote-openai-compatible"
  | "none";

/** Telemetry for how a search result was ranked (never pretends hash-vector is neural). */
export interface VaultSearchRetrievalMeta {
  embeddingBackend: VaultRetrievalEmbeddingBackend;
  fusion?: "rrf" | "weighted" | "semantic-only" | "lexical-only";
  isSemantic: boolean;
  isNeuralEmbedding?: boolean;
}

/** Search result from vault search */
export interface VaultSearchResult {
  path: string;
  title: string | null;
  tags: string[];
  type: string | null;
  snippet?: string;
  similarity?: number;
  retrievalMeta?: VaultSearchRetrievalMeta;
}

/** Vault activity event for the activity feed */
export interface VaultActivity {
  id: string;
  action: "created" | "updated" | "deleted" | "linked";
  path: string;
  reason?: string;
  timestamp: Date;
}

/** Storage abstraction interface */
export interface VaultStorage {
  read(userId: string, path: string): Promise<string | null>;
  write(userId: string, path: string, content: string): Promise<void>;
  delete(userId: string, path: string): Promise<void>;
  list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]>;
  exists(userId: string, path: string): Promise<boolean>;
}

/**
 * Atomic content + revision-head snapshot for a live note.
 * Backends must load these fields in one readonly transaction / one SQL statement
 * so concurrent writers cannot tear content from rev N vs currentRevisionId from N+1.
 */
export type VaultNoteSnapshot = {
  content: string;
  noteId: string;
  currentRevisionId: string | null;
  createdAt: number;
  updatedAt: number;
  path: string;
};

/** Outcome of an atomic expectedRevisionId compare-and-swap mutation. */
export type ExpectedRevisionMutationOutcome = "written" | "deleted" | "conflict";

/** Vault storage with stable note ids and revision history. */
export interface RevisionCapableVaultStorage extends VaultStorage {
  getNoteHead(userId: string, path: string): Promise<NoteHead | null>;
  getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null>;
  listNoteHeads(userId: string): Promise<NoteHead[]>;
  /**
   * Read note content and revision head metadata atomically.
   * Optional only for thin adapters that cannot implement it; callers should
   * prefer this over composing `read` + `getNoteHead`.
   */
  readNoteSnapshot?(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null>;
  moveNote(
    userId: string,
    fromPath: string,
    toPath: string,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ): Promise<NoteHead>;
  listRevisions(userId: string, noteId: string): Promise<NoteRevision[]>;
  getRevision(userId: string, revisionId: string): Promise<NoteRevision | null>;
  restoreRevision(userId: string, revisionId: string): Promise<NoteHead>;
  /** Apply a remote revision verbatim (sync ingest); does not mint new ids. */
  applySyncedRevision(userId: string, revision: NoteRevision): Promise<SyncApplyResult>;
  /** Every revision row for a user (relay backfill, key rotation). */
  listAllRevisionsForUser(userId: string): Promise<NoteRevision[]>;
  /** Persist an out-of-order revision without mutating note head. */
  storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void>;
  /** Record a merge resolution revision and materialize the new applied head. */
  commitMergeRevision(
    userId: string,
    commit: import("@/lib/vault/revision-cas").MergeRevisionCommit,
  ): Promise<NoteHead>;
  /**
   * Atomic compare-and-swap write: check expectedRevisionId inside the storage
   * transaction / row lock so concurrent writers cannot both succeed.
   * Optional for thin hosted adapters that do not mutate locally.
   */
  writeWithExpectedRevision?(
    userId: string,
    path: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict">;
  /**
   * Atomic create-only write: existence check + insert inside one storage
   * transaction / row lock. Never overwrites a live note at the path.
   */
  writeCreateOnly?(
    userId: string,
    path: string,
    content: string,
  ): Promise<"created" | "already_exists">;
  /**
   * Atomic compare-and-swap delete against expectedRevisionId inside the
   * storage transaction / row lock.
   */
  deleteWithExpectedRevision?(
    userId: string,
    path: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict">;
  /**
   * Atomic remove of an unchanged create-only note: when the live head still
   * matches noteId + revisionId + raw content, delete the path head, note-head
   * row, and every revision row for that noteId in one transaction. Used by
   * adoption rollback so ciphertext history is not left behind a tombstone.
   * Returns "conflict" when another writer changed or deleted the note.
   */
  expungeUnchangedNote?(
    userId: string,
    path: string,
    expected: {
      noteId: string;
      revisionId: string;
      rawContent: string;
    },
  ): Promise<"expunged" | "conflict">;
}
