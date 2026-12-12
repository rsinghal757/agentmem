import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import {
  extractBody,
  extractHeadings,
  extractWikilinks,
  parseFrontmatter,
} from "@/lib/vault/markdown";
import { countWords } from "@/lib/vault/markdown";
import {
  DEFAULT_EMBEDDING_BACKEND,
  embedTextLocal,
  type EmbeddingBackendId,
} from "./embeddings";
import { hashVaultNoteContent } from "./content-hash";
import type { VaultSearchDocument } from "./types";

export interface BuildSearchDocumentOptions {
  updatedAt?: number;
  embeddingsEnabled?: boolean;
  /** Defaults to offline local-dense. Never silently uses remote. */
  embeddingBackend?: EmbeddingBackendId;
}

/** Build a derived {@link VaultSearchDocument} from canonical markdown content. */
export function buildSearchDocument(
  userId: string,
  path: string,
  content: string,
  options: BuildSearchDocumentOptions = {},
): VaultSearchDocument | null {
  if (!path.endsWith(".md")) return null;
  if (isEncryptedNoteEnvelope(content)) return null;

  const frontmatter = parseFrontmatter(content);
  const body = extractBody(content);
  const headings = extractHeadings(content);
  const wikilinks = extractWikilinks(content);
  const title = frontmatter?.title?.trim() || null;
  const tags = frontmatter?.tags ?? [];
  const type = frontmatter?.type ?? null;
  const pathTokens = path
    .replace(/\.md$/i, "")
    .split("/")
    .filter(Boolean)
    .join(" ");
  const corpusParts = [
    path,
    pathTokens,
    title ?? "",
    tags.join(" "),
    headings.join(" "),
    body,
    wikilinks.join(" "),
  ];
  const corpus = corpusParts.join("\n").toLowerCase();

  const doc: VaultSearchDocument = {
    userId,
    path,
    title,
    tags,
    type,
    corpus,
    body,
    headings,
    wikilinks,
    updatedAt: options.updatedAt ?? Date.now(),
    wordCount: countWords(content),
    contentHash: hashVaultNoteContent(content),
    indexVersion: 0,
  };

  if (options.embeddingsEnabled) {
    const backend =
      options.embeddingBackend === "remote-openai-compatible"
        ? DEFAULT_EMBEDDING_BACKEND
        : (options.embeddingBackend ?? DEFAULT_EMBEDDING_BACKEND);
    // Index writes stay local-sync; remote embeddings are query-time / explicit only.
    doc.embedding = embedTextLocal(corpus, backend === "hash-vector" ? "hash-vector" : "local-dense");
    doc.embeddingBackend = backend === "hash-vector" ? "hash-vector" : "local-dense";
  }

  return doc;
}
