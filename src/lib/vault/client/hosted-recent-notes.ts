import { buildRecentNoteExcerpt, lockedRecentNotePlaceholder } from "./recent-notes";
import type { RecentNote } from "./recent-notes";
import type { parseFrontmatter } from "@/lib/vault/markdown";

export type DecryptedVaultFileForRecent = {
  path: string;
  content: string;
  frontmatter: ReturnType<typeof parseFrontmatter>;
  wordCount: number;
};

export type HostedRecentNoteWire = {
  path: string;
  updatedAt: string | null;
  encrypted?: boolean;
  title?: string;
  type?: string | null;
  tags?: string[];
  excerpt?: string;
  wordCount?: number;
};

function lockedHostedPlaceholder(row: HostedRecentNoteWire): RecentNote {
  return lockedRecentNotePlaceholder(row.path, row.updatedAt);
}

/** Enrich ciphertext-only recent rows using decrypted reads when the vault session is unlocked. */
export async function enrichHostedRecentNotes(
  wireNotes: HostedRecentNoteWire[],
  options: {
    vaultUnlocked: boolean;
    readDecrypted: (path: string) => Promise<DecryptedVaultFileForRecent>;
  },
): Promise<RecentNote[]> {
  return Promise.all(
    wireNotes.map(async (row) => {
      if (!row.encrypted) {
        return {
          path: row.path,
          title: row.title ?? row.path,
          type: row.type ?? null,
          tags: row.tags ?? [],
          excerpt: row.excerpt ?? "",
          wordCount: row.wordCount ?? 0,
          updatedAt: row.updatedAt,
        };
      }
      if (!options.vaultUnlocked) {
        return lockedHostedPlaceholder(row);
      }
      const read = await options.readDecrypted(row.path);
      return {
        path: row.path,
        title:
          read.frontmatter?.title ||
          row.path.split("/").pop()?.replace(/\.md$/, "") ||
          row.path,
        type: read.frontmatter?.type ?? null,
        tags: read.frontmatter?.tags ?? [],
        excerpt: buildRecentNoteExcerpt(read.content),
        wordCount: read.wordCount,
        updatedAt: row.updatedAt ?? read.frontmatter?.updated ?? null,
      };
    }),
  );
}