import type { VaultStorage } from "@/types/vault";
import { countWords, extractBody, parseFrontmatter } from "@/lib/vault/markdown";

type VaultStorageWithUpdatedAt = VaultStorage & {
  listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]>;
};

function storageSupportsUpdatedAt(storage: VaultStorage): storage is VaultStorageWithUpdatedAt {
  return (
    typeof (storage as VaultStorageWithUpdatedAt).listWithUpdatedAt === "function"
  );
}
export type RecentNote = {
  path: string;
  title: string;
  type: string | null;
  tags: string[];
  excerpt: string;
  wordCount: number;
  updatedAt: string | null;
};

const EXCERPT_LENGTH = 150;

function buildExcerpt(content: string): string {
  return extractBody(content)
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/[*_`>#[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_LENGTH);
}

function noteFromContent(
  path: string,
  content: string,
  updatedAt: Date | null,
): RecentNote {
  const frontmatter = parseFrontmatter(content);
  const fallbackTitle = path.split("/").pop()?.replace(/\.md$/, "") || path;

  let updatedIso: string | null = null;
  if (updatedAt && !Number.isNaN(updatedAt.getTime())) {
    updatedIso = updatedAt.toISOString();
  } else if (frontmatter?.updated) {
    updatedIso = frontmatter.updated;
  }

  return {
    path,
    title: frontmatter?.title || fallbackTitle,
    type: frontmatter?.type || null,
    tags: frontmatter?.tags || [],
    excerpt: buildExcerpt(content),
    wordCount: countWords(content),
    updatedAt: updatedIso,
  };
}

/** Recent notes from any {@link VaultStorage} (sorted newest first). */
export async function listRecentVaultNotes(
  userId: string,
  storage: VaultStorage,
  limit: number,
): Promise<RecentNote[]> {
  const capped = Math.min(Math.max(limit, 1), 50);

  if (storageSupportsUpdatedAt(storage)) {
    const rows = await storage.listWithUpdatedAt(userId);
    const notes: RecentNote[] = [];

    for (const row of rows) {
      if (!row.path.endsWith(".md")) continue;
      const content = await storage.read(userId, row.path);
      if (!content) continue;
      notes.push(
        noteFromContent(row.path, content, new Date(row.updatedAt)),
      );
    }

    notes.sort((a, b) => {
      const at = a.updatedAt ? Date.parse(a.updatedAt) : 0;
      const bt = b.updatedAt ? Date.parse(b.updatedAt) : 0;
      return bt - at;
    });
    return notes.slice(0, capped);
  }

  const paths = await storage.list(userId, "", true);
  const mdFiles = paths.filter((p) => p.endsWith(".md"));
  const notes: RecentNote[] = [];

  for (const path of mdFiles) {
    const content = await storage.read(userId, path);
    if (!content) continue;
    const fm = parseFrontmatter(content);
    const updatedAt = fm?.updated ? new Date(fm.updated) : null;
    notes.push(noteFromContent(path, content, updatedAt));
  }

  notes.sort((a, b) => {
    const at = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const bt = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return bt - at;
  });

  return notes.slice(0, capped);
}