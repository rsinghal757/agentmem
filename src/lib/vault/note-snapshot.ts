import type {
  NoteHead,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
  VaultStorage,
} from "@/types/vault";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { isVaultNoteContentMissing } from "@/lib/vault/retrieval/vault-note-content";

/**
 * Prefer a backend atomic snapshot. Falls back to sequential read+head only when
 * the storage adapter does not implement `readNoteSnapshot` (should be rare).
 */
export async function readVaultNoteSnapshot(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<VaultNoteSnapshot | null> {
  const normalizedPath = normalizeVaultPath(path);
  if (isRevisionCapableStorage(storage) && typeof storage.readNoteSnapshot === "function") {
    return storage.readNoteSnapshot(userId, normalizedPath);
  }
  const content = await storage.read(userId, normalizedPath);
  if (isVaultNoteContentMissing(content)) {
    return null;
  }
  if (!isRevisionCapableStorage(storage)) {
    return {
      content,
      noteId: "",
      currentRevisionId: null,
      createdAt: 0,
      updatedAt: 0,
      path: normalizedPath,
    };
  }
  const head = await storage.getNoteHead(userId, normalizedPath);
  if (!head) {
    return {
      content,
      noteId: "",
      currentRevisionId: null,
      createdAt: 0,
      updatedAt: 0,
      path: normalizedPath,
    };
  }
  return snapshotFromContentAndHead(content, head);
}

export function snapshotFromContentAndHead(
  content: string,
  head: NoteHead,
): VaultNoteSnapshot {
  return {
    content,
    noteId: head.noteId,
    currentRevisionId: head.currentRevisionId,
    createdAt: head.createdAt,
    updatedAt: head.updatedAt,
    path: head.path,
  };
}

/** Tear-prone composition used only in regression repros. */
export async function readContentThenHeadTorn(
  storage: RevisionCapableVaultStorage,
  userId: string,
  path: string,
): Promise<{ content: string; currentRevisionId: string | null } | null> {
  const normalizedPath = normalizeVaultPath(path);
  const content = await storage.read(userId, normalizedPath);
  if (isVaultNoteContentMissing(content)) {
    return null;
  }
  const head = await storage.getNoteHead(userId, normalizedPath);
  return {
    content,
    currentRevisionId: head?.currentRevisionId ?? null,
  };
}
