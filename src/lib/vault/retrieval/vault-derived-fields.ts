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

/** Metadata columns derived from canonical markdown (hosted index). */
export function deriveVaultNoteFields(
  content: string,
  options: { embeddingsEnabled?: boolean } = {},
): VaultNoteDerivedFields {
  const frontmatter = parseFrontmatter(content);
  const doc = buildSearchDocument("derive", "note.md", content, {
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