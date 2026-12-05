import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { extractBody, extractWikilinks, parseFrontmatter } from "@/lib/vault/markdown";
import { countWords } from "@/lib/vault/markdown";
import { localTextEmbedding } from "./embeddings";
import { hashVaultNoteContent } from "./content-hash";
import type { VaultSearchDocument } from "./types";

export interface BuildSearchDocumentOptions {
  updatedAt?: number;
  embeddingsEnabled?: boolean;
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
  const wikilinks = extractWikilinks(content);
  const title = frontmatter?.title?.trim() || null;
  const tags = frontmatter?.tags ?? [];
  const type = frontmatter?.type ?? null;
  const corpusParts = [
    title ?? "",
    tags.join(" "),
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
    wikilinks,
    updatedAt: options.updatedAt ?? Date.now(),
    wordCount: countWords(content),
    contentHash: hashVaultNoteContent(content),
    indexVersion: 0,
  };

  if (options.embeddingsEnabled) {
    doc.embedding = localTextEmbedding(corpus);
  }

  return doc;
}