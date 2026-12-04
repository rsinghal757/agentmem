import type { VaultStorage } from "@/types/vault";
import { countWords, extractBody, parseFrontmatter } from "@/lib/vault/markdown";
import { readVaultNoteForAggregate } from "@/lib/vault/safe-vault-read";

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
  /** Set when ciphertext exists but the vault session is locked (no excerpt). */
  encrypted?: boolean;
};

const EXCERPT_LENGTH = 150;

export function buildRecentNoteExcerpt(content: string): string {
  return extractBody(content)
    .replace(/^#{1,6}\s+.*$/gm, "")
    .replace(/[*_`>#[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, EXCERPT_LENGTH);
}

export function lockedRecentNotePlaceholder(
  path: string,
  updatedAt: string | null,
): RecentNote {
  const fallbackTitle = path.split("/").pop()?.replace(/\.md$/, "") || path;
  return {
    path,
    title: fallbackTitle,
    type: null,
    tags: [],
    excerpt: "",
    wordCount: 0,
    updatedAt,
    encrypted: true,
  };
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
    excerpt: buildRecentNoteExcerpt(content),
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
      const updatedIso = new Date(row.updatedAt).toISOString();
      const read = await readVaultNoteForAggregate(storage, userId, row.path);
      if (read.kind === "missing") continue;
      if (read.kind === "encrypted_locked") {
        notes.push(lockedRecentNotePlaceholder(row.path, updatedIso));
        continue;
      }
      notes.push(noteFromContent(row.path, read.content, new Date(row.updatedAt)));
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
    const read = await readVaultNoteForAggregate(storage, userId, path);
    if (read.kind === "missing") continue;
    if (read.kind === "encrypted_locked") {
      notes.push(lockedRecentNotePlaceholder(path, null));
      continue;
    }
    const fm = parseFrontmatter(read.content);
    const updatedAt = fm?.updated ? new Date(fm.updated) : null;
    notes.push(noteFromContent(path, read.content, updatedAt));
  }

  notes.sort((a, b) => {
    const at = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const bt = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    return bt - at;
  });

  return notes.slice(0, capped);
}