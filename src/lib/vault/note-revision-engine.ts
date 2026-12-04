import { v4 as uuidv4 } from "uuid";
import { VaultRestorePathConflictError } from "./errors";
import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  RevisionOperation,
  VaultStorage,
} from "@/types/vault";

export const VAULT_NOTE_SCHEMA_VERSION = 1;

export function isRevisionCapableStorage(
  storage: VaultStorage,
): storage is RevisionCapableVaultStorage {
  return (
    typeof (storage as RevisionCapableVaultStorage).getNoteHead === "function" &&
    typeof (storage as RevisionCapableVaultStorage).listRevisions === "function"
  );
}

export function newNoteId(): string {
  return uuidv4();
}

export function newRevisionId(): string {
  return uuidv4();
}

export function createNoteRevision(input: {
  noteId: string;
  path: string;
  markdown: string;
  operation: RevisionOperation;
  parentRevisionIds: string[];
  meta?: Record<string, unknown>;
  revisionId?: string;
  timestamp?: number;
}): NoteRevision {
  return {
    revisionId: input.revisionId ?? newRevisionId(),
    noteId: input.noteId,
    parentRevisionIds: [...input.parentRevisionIds],
    operation: input.operation,
    markdown: input.markdown,
    path: input.path,
    timestamp: input.timestamp ?? Date.now(),
    schemaVersion: VAULT_NOTE_SCHEMA_VERSION,
    meta: input.meta,
  };
}

export function buildHeadForCreate(
  userId: string,
  path: string,
  revisionId: string,
  now: number,
  noteId?: string,
): NoteHead {
  return {
    userId,
    noteId: noteId ?? newNoteId(),
    path,
    currentRevisionId: revisionId,
    createdAt: now,
    updatedAt: now,
    deleted: false,
  };
}

export function revisionParentIds(head: NoteHead | null): string[] {
  return head?.currentRevisionId ? [head.currentRevisionId] : [];
}

const REVISION_OPERATION_RANK: Record<RevisionOperation, number> = {
  create: 0,
  update: 1,
  move: 2,
  delete: 3,
};

/** Sort revisions oldest-first by timestamp, operation rank, then revisionId. */
export function sortRevisionsChronologically(revisions: NoteRevision[]): NoteRevision[] {
  return [...revisions].sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
    const rankDiff =
      REVISION_OPERATION_RANK[a.operation] - REVISION_OPERATION_RANK[b.operation];
    if (rankDiff !== 0) return rankDiff;
    return a.revisionId.localeCompare(b.revisionId);
  });
}

/** Pick the revision that no other revision lists as a parent (DAG head). */
export function findHeadRevision(revisions: NoteRevision[]): NoteRevision | null {
  if (revisions.length === 0) return null;
  const referencedParents = new Set(
    revisions.flatMap((revision) => revision.parentRevisionIds),
  );
  const heads = revisions.filter((revision) => !referencedParents.has(revision.revisionId));
  if (heads.length === 1) {
    return heads[0]!;
  }
  return sortRevisionsChronologically(revisions).at(-1) ?? null;
}

/** Verify each revision's parents appear earlier in the chain (single-parent linear history). */
export function validateLinearRevisionChain(revisions: NoteRevision[]): boolean {
  const byId = new Map(revisions.map((r) => [r.revisionId, r]));
  const sorted = sortRevisionsChronologically(revisions);
  const seen = new Set<string>();

  for (const revision of sorted) {
    for (const parentId of revision.parentRevisionIds) {
      if (!parentId) continue;
      if (!byId.has(parentId) || !seen.has(parentId)) {
        return false;
      }
    }
    seen.add(revision.revisionId);
  }
  return true;
}

export function resolveRestoreContent(revision: NoteRevision): string {
  if (revision.operation === "delete") {
    throw new Error("Cannot restore a delete tombstone revision directly");
  }
  return revision.markdown;
}

/** Reject restores that would clobber a different live note at the same path. */
export function assertRestorePathAvailable(
  restoringNoteId: string,
  path: string,
  occupantNoteId: string | null | undefined,
): void {
  if (occupantNoteId && occupantNoteId !== restoringNoteId) {
    throw new VaultRestorePathConflictError(path, restoringNoteId, occupantNoteId);
  }
}

export function revisionAfterPathUpsert(input: {
  proposedNoteId: string;
  winningNoteId: string;
  winningCurrentRevisionId: string | null;
  path: string;
  markdown: string;
}): NoteRevision {
  if (input.proposedNoteId === input.winningNoteId) {
    return createNoteRevision({
      noteId: input.winningNoteId,
      path: input.path,
      markdown: input.markdown,
      operation: "create",
      parentRevisionIds: [],
    });
  }
  return createNoteRevision({
    noteId: input.winningNoteId,
    path: input.path,
    markdown: input.markdown,
    operation: "update",
    parentRevisionIds: revisionParentIds({
      userId: "",
      noteId: input.winningNoteId,
      path: input.path,
      currentRevisionId: input.winningCurrentRevisionId,
      createdAt: 0,
      updatedAt: 0,
    }),
  });
}