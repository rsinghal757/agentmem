import {
  countWords,
  extractWikilinks,
  parseFrontmatter,
} from "@/lib/vault/markdown";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";

export function hostedVaultReadMetadata(content: string): {
  encrypted: boolean;
  frontmatter: ReturnType<typeof parseFrontmatter>;
  wikilinks: string[];
  wordCount: number;
} {
  if (isEncryptedNoteEnvelope(content)) {
    return {
      encrypted: true,
      frontmatter: parseFrontmatter(""),
      wikilinks: [],
      wordCount: 0,
    };
  }
  return {
    encrypted: false,
    frontmatter: parseFrontmatter(content),
    wikilinks: extractWikilinks(content),
    wordCount: countWords(content),
  };
}