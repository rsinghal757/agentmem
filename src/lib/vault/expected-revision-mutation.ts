/**
 * Optimistic concurrency for vault mutations via expectedRevisionId.
 *
 * Callers pass the revision they read (or the agent-edit afterRevisionId for
 * undo). On mismatch the live head is left untouched and the divergent write
 * is preserved as an orphan branch and/or conflict sibling copy.
 *
 * When storage exposes writeWithExpectedRevision / deleteWithExpectedRevision,
 * the compare-and-swap runs inside the storage transaction (true atomic CAS).
 */
import type { NoteHead, NoteRevision, RevisionCapableVaultStorage, VaultStorage } from "@/types/vault";
import { guaranteedUniqueConflictCopyPath } from "@/lib/vault/client/import-conflict-path";
import {
  VaultNoteAlreadyExistsError,
  VaultRevisionConflictError,
} from "@/lib/vault/errors";
import {
  createNoteRevision,
  isRevisionCapableStorage,
} from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";

export type RevisionPreservation = {
  orphanRevisionId?: string;
  conflictPath?: string;
};

/**
 * Live head revision id for CAS comparisons.
 * Deleted heads still expose their tombstone `currentRevisionId` so undoing a
 * delete can compare against the agent edit's afterRevisionId.
 */
export function liveRevisionId(head: NoteHead | null): string | null {
  if (!head) return null;
  return head.currentRevisionId;
}

/** True when the head is a live (non-deleted) note matching expected. */
export function expectedRevisionMatches(
  head: NoteHead | null,
  expectedRevisionId: string | null,
): boolean {
  if (!head || head.deleted) {
    return expectedRevisionId === null;
  }
  return head.currentRevisionId === expectedRevisionId;
}

function hasAtomicWrite(
  storage: RevisionCapableVaultStorage,
): storage is RevisionCapableVaultStorage & {
  writeWithExpectedRevision: NonNullable<
    RevisionCapableVaultStorage["writeWithExpectedRevision"]
  >;
} {
  return typeof storage.writeWithExpectedRevision === "function";
}

function hasAtomicCreateOnly(
  storage: RevisionCapableVaultStorage,
): storage is RevisionCapableVaultStorage & {
  writeCreateOnly: NonNullable<RevisionCapableVaultStorage["writeCreateOnly"]>;
} {
  return typeof storage.writeCreateOnly === "function";
}

/**
 * Atomic create-only write. Never overwrites an existing live note.
 * Throws {@link VaultNoteAlreadyExistsError} on collision.
 */
export async function writeNoteCreateOnly(
  storage: VaultStorage,
  userId: string,
  path: string,
  content: string,
): Promise<void> {
  const normalizedPath = normalizeVaultPath(path);

  if (!isRevisionCapableStorage(storage)) {
    if (await storage.exists(userId, normalizedPath)) {
      throw new VaultNoteAlreadyExistsError(normalizedPath);
    }
    await storage.write(userId, normalizedPath, content);
    return;
  }

  if (hasAtomicCreateOnly(storage)) {
    const outcome = await storage.writeCreateOnly(
      userId,
      normalizedPath,
      content,
    );
    if (outcome === "created") return;
    throw new VaultNoteAlreadyExistsError(normalizedPath);
  }

  // Fallback: create-only via expectedRevisionId: null CAS.
  if (hasAtomicWrite(storage)) {
    const outcome = await storage.writeWithExpectedRevision(
      userId,
      normalizedPath,
      content,
      null,
    );
    if (outcome === "written") return;
    throw new VaultNoteAlreadyExistsError(normalizedPath);
  }

  const head = await storage.getNoteHead(userId, normalizedPath);
  if (head && !head.deleted) {
    throw new VaultNoteAlreadyExistsError(normalizedPath);
  }
  await storage.write(userId, normalizedPath, content);
}

function hasAtomicDelete(
  storage: RevisionCapableVaultStorage,
): storage is RevisionCapableVaultStorage & {
  deleteWithExpectedRevision: NonNullable<
    RevisionCapableVaultStorage["deleteWithExpectedRevision"]
  >;
} {
  return typeof storage.deleteWithExpectedRevision === "function";
}

/**
 * True when storage exposes atomic expected-revision CAS helpers.
 * Wrappers such as {@link EncryptionPolicyVaultStorage} must delegate these
 * so hosted PUT / agent writes do not silently use the non-atomic fallback.
 */
export function hasAtomicExpectedRevisionMutation(
  storage: VaultStorage,
): boolean {
  if (!isRevisionCapableStorage(storage)) return false;
  return hasAtomicWrite(storage) && hasAtomicDelete(storage);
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

  if (hasAtomicWrite(storage)) {
    const outcome = await storage.writeWithExpectedRevision(
      userId,
      normalizedPath,
      content,
      expectedRevisionId,
    );
    if (outcome === "written") return;

    const head = await storage.getNoteHead(userId, normalizedPath);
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

  // Legacy non-atomic fallback (adapters without CAS helpers).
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

  if (hasAtomicDelete(storage)) {
    const outcome = await storage.deleteWithExpectedRevision(
      userId,
      normalizedPath,
      expectedRevisionId,
    );
    if (outcome === "deleted") return;
    const head = await storage.getNoteHead(userId, normalizedPath);
    throw new VaultRevisionConflictError(
      normalizedPath,
      expectedRevisionId,
      liveRevisionId(head),
    );
  }

  const head = await storage.getNoteHead(userId, normalizedPath);
  if (!expectedRevisionMatches(head, expectedRevisionId)) {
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
 * For deletes, the expected head is the tombstone revision id.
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
