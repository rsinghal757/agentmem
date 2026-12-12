/**
 * Optimistic concurrency for vault mutations via expectedRevisionId.
 *
 * Callers pass the revision they read (or the agent-edit afterRevisionId for
 * undo). On mismatch the live head is left untouched and the divergent write
 * is preserved as an orphan branch and/or conflict sibling copy.
 */
import type { NoteHead, NoteRevision, VaultStorage } from "@/types/vault";
import { guaranteedUniqueConflictCopyPath } from "@/lib/vault/client/import-conflict-path";
import { VaultRevisionConflictError } from "@/lib/vault/errors";
import {
  createNoteRevision,
  isRevisionCapableStorage,
} from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";

export type RevisionPreservation = {
  orphanRevisionId?: string;
  conflictPath?: string;
};

function liveRevisionId(head: NoteHead | null): string | null {
  if (!head || head.deleted) return null;
  return head.currentRevisionId;
}

export function expectedRevisionMatches(
  head: NoteHead | null,
  expectedRevisionId: string | null,
): boolean {
  return liveRevisionId(head) === expectedRevisionId;
}

async function tryStoreOrphanBranch(
  storage: VaultStorage,
  userId: string,
  params: {
    noteId: string;
    path: string;
    content: string;
    expectedRevisionId: string | null;
    actualRevisionId: string | null;
    operation: NoteRevision["operation"];
  },
): Promise<string | undefined> {
  if (!isRevisionCapableStorage(storage)) return undefined;
  const orphan = createNoteRevision({
    noteId: params.noteId,
    path: params.path,
    markdown: params.content,
    operation: params.operation,
    parentRevisionIds: params.expectedRevisionId ? [params.expectedRevisionId] : [],
    meta: {
      conflictKind: "stale_expected_revision",
      conflictWithRevisionId: params.actualRevisionId,
    },
  });
  try {
    await storage.storeOrphanRevision(userId, orphan);
    return orphan.revisionId;
  } catch {
    return undefined;
  }
}

async function writeConflictSiblingCopy(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
): Promise<string> {
  const conflictPath = guaranteedUniqueConflictCopyPath(path);
  await storage.write(userId, conflictPath, content);
  return conflictPath;
}

/**
 * Preserve a rejected write so concurrent edits are never silently dropped.
 * Prefers an orphan branch tip (feeds conflict UI); falls back to a sibling copy.
 */
export async function preserveDivergentWrite(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
  expectedRevisionId: string | null,
  actualHead: NoteHead | null,
): Promise<RevisionPreservation> {
  const normalizedPath = normalizeVaultPath(path);
  const preservation: RevisionPreservation = {};

  if (actualHead?.noteId) {
    const orphanRevisionId = await tryStoreOrphanBranch(storage, userId, {
      noteId: actualHead.noteId,
      path: normalizedPath,
      content,
      expectedRevisionId,
      actualRevisionId: liveRevisionId(actualHead),
      operation: "update",
    });
    if (orphanRevisionId) {
      preservation.orphanRevisionId = orphanRevisionId;
    }
  }

  if (!preservation.orphanRevisionId) {
    preservation.conflictPath = await writeConflictSiblingCopy(
      storage,
      userId,
      normalizedPath,
      content,
    );
  }

  return preservation;
}

export async function writeNoteWithExpectedRevision(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
  expectedRevisionId: string | null,
): Promise<void> {
  const normalizedPath = normalizeVaultPath(path);

  if (!isRevisionCapableStorage(storage)) {
    await storage.write(userId, normalizedPath, content);
    return;
  }

  const head = await storage.getNoteHead(userId, normalizedPath);
  if (!expectedRevisionMatches(head, expectedRevisionId)) {
    const preservation = await preserveDivergentWrite(
      storage,
      userId,
      normalizedPath,
      content,
      expectedRevisionId,
      head,
    );
    throw new VaultRevisionConflictError(
      normalizedPath,
      expectedRevisionId,
      liveRevisionId(head),
      preservation,
    );
  }

  await storage.write(userId, normalizedPath, content);
}

export async function deleteNoteWithExpectedRevision(
  storage: VaultStorage,
  userId: string,
  path: string,
  expectedRevisionId: string | null,
): Promise<void> {
  const normalizedPath = normalizeVaultPath(path);

  if (!isRevisionCapableStorage(storage)) {
    await storage.delete(userId, normalizedPath);
    return;
  }

  const head = await storage.getNoteHead(userId, normalizedPath);
  if (!expectedRevisionMatches(head, expectedRevisionId)) {
    // Live note (and any newer edits) stay; rejected delete is a no-op preserve.
    throw new VaultRevisionConflictError(
      normalizedPath,
      expectedRevisionId,
      liveRevisionId(head),
    );
  }

  await storage.delete(userId, normalizedPath);
}

/**
 * Restore a historical revision only when the live head is still
 * {@link expectedHeadRevisionId} (typically the agent edit's afterRevisionId).
 */
export async function restoreRevisionWithExpectedHead(
  storage: VaultStorage,
  userId: string,
  revisionId: string,
  expectedHeadRevisionId: string | null,
): Promise<NoteHead> {
  if (!isRevisionCapableStorage(storage)) {
    throw new Error("restore_requires_revision_storage");
  }

  const revision = await storage.getRevision(userId, revisionId);
  if (!revision) {
    throw new Error(`Revision not found: ${revisionId}`);
  }

  const head = await storage.getNoteHeadById(userId, revision.noteId);
  const actual = liveRevisionId(head);
  if (expectedHeadRevisionId !== null && actual !== expectedHeadRevisionId) {
    throw new VaultRevisionConflictError(
      head?.path ?? revision.path,
      expectedHeadRevisionId,
      actual,
    );
  }

  return storage.restoreRevision(userId, revisionId);
}
