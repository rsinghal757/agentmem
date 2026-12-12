import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { countWords, extractWikilinks, parseFrontmatter } from "@/lib/vault/markdown";
import { serializeEmbedding } from "./embeddings";
import { buildSearchDocument } from "./search-document";

export interface VaultNoteDerivedFields {
  title: string | null;
  tags: string | null;
  noteType: string | null;
  wikilinks: string | null;
  wordCount: number;
  searchBody: string | null;
  embeddingJson: string | null;
}

/** Scrubbed metadata for ciphertext heads — no plaintext in hosted index columns. */
export function deriveEncryptedVaultNoteFields(): VaultNoteDerivedFields {
  return {
    title: null,
    tags: null,
    noteType: null,
    wikilinks: null,
    wordCount: 0,
    searchBody: null,
    embeddingJson: null,
  };
}

/** Metadata columns for a stored vault body (plaintext derivation or ciphertext scrub). */
export function deriveStoredVaultNoteFields(
  content: string,
  options: { embeddingsEnabled?: boolean; path?: string } = {},
): VaultNoteDerivedFields {
  if (isEncryptedNoteEnvelope(content)) {
    return deriveEncryptedVaultNoteFields();
  }
  return deriveVaultNoteFields(content, options);
}

/** Metadata columns derived from canonical markdown (hosted index). */
export function deriveVaultNoteFields(
  content: string,
  options: { embeddingsEnabled?: boolean; path?: string } = {},
): VaultNoteDerivedFields {
  const frontmatter = parseFrontmatter(content);
  const doc = buildSearchDocument("derive", options.path ?? "note.md", content, {
    embeddingsEnabled: options.embeddingsEnabled,
  });

  const tags = frontmatter?.tags?.length ? frontmatter.tags.join(",") : null;
  const wikilinks = extractWikilinks(content);
  const wikilinksSerialized = wikilinks.length ? wikilinks.join(",") : null;

  return {
    title: frontmatter?.title?.trim() || null,
    tags,
    noteType: frontmatter?.type ?? null,
    wikilinks: wikilinksSerialized,
    wordCount: countWords(content),
    searchBody: doc?.corpus ?? null,
    embeddingJson: serializeEmbedding(doc?.embedding),
  };
}