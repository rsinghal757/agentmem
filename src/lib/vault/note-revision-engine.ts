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
  merge: 1,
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
export function findHeadRevision(
  revisions: NoteRevision[],
  options?: { preferredRevisionId?: string | null },
): NoteRevision | null {
  if (revisions.length === 0) return null;
  const byId = new Set(revisions.map((revision) => revision.revisionId));
  const referencedAsParent = new Set(
    revisions.flatMap((revision) =>
      revision.parentRevisionIds.filter((parentId) => byId.has(parentId)),
    ),
  );
  const heads = revisions.filter(
    (revision) => !referencedAsParent.has(revision.revisionId),
  );
  if (heads.length === 0) return null;
  if (heads.length === 1) return heads[0]!;

  if (options?.preferredRevisionId) {
    const preferred = heads.find((h) => h.revisionId === options.preferredRevisionId);
    if (preferred) return preferred;
  }

  const nonDelete = heads.filter((revision) => revision.operation !== "delete");
  const pool = nonDelete.length > 0 ? nonDelete : heads;
  return [...pool].sort((a, b) => a.revisionId.localeCompare(b.revisionId)).at(-1)!;
}

/** Order revisions parent-before-child using the revision graph (deterministic on ties). */
export function sortRevisionsByAncestry(revisions: NoteRevision[]): NoteRevision[] {
  if (revisions.length <= 1) return [...revisions];
  const byId = new Map(revisions.map((revision) => [revision.revisionId, revision]));
  const parentCount = new Map<string, number>();
  const children = new Map<string, string[]>();

  for (const revision of revisions) {
    const knownParents = revision.parentRevisionIds.filter((parentId) => byId.has(parentId));
    parentCount.set(revision.revisionId, knownParents.length);
    for (const parentId of knownParents) {
      const list = children.get(parentId) ?? [];
      list.push(revision.revisionId);
      children.set(parentId, list);
    }
  }

  const queue = revisions
    .filter((revision) => (parentCount.get(revision.revisionId) ?? 0) === 0)
    .sort((a, b) => a.revisionId.localeCompare(b.revisionId));
  const ordered: NoteRevision[] = [];

  while (queue.length > 0) {
    const revision = queue.shift()!;
    ordered.push(revision);
    for (const childId of children.get(revision.revisionId) ?? []) {
      const nextCount = (parentCount.get(childId) ?? 1) - 1;
      parentCount.set(childId, nextCount);
      if (nextCount === 0) {
        queue.push(byId.get(childId)!);
        queue.sort((a, b) => a.revisionId.localeCompare(b.revisionId));
      }
    }
  }

  return ordered;
}

export function headFromRevisionGraph(
  userId: string,
  noteId: string,
  revisions: NoteRevision[],
  preferredHeadRevisionId?: string | null,
): NoteHead | null {
  if (revisions.length === 0) return null;
  const ordered = sortRevisionsByAncestry(revisions);
  const headRevision = findHeadRevision(revisions, {
    preferredRevisionId: preferredHeadRevisionId,
  });
  if (!headRevision) return null;
  const root = ordered[0] ?? headRevision;
  return {
    userId,
    noteId,
    path: headRevision.path,
    currentRevisionId: headRevision.revisionId,
    createdAt: root.timestamp,
    updatedAt: headRevision.timestamp,
    deleted: headRevision.operation === "delete",
  };
}

/** Destination path for restore: live non-delete head path, else historical revision path. */
export function restoreDestinationPath(
  parentHead: NoteHead | null,
  historicalRevisionPath: string,
): string {
  return parentHead && !parentHead.deleted ? parentHead.path : historicalRevisionPath;
}

/** Prefer the retained applied head (including delete tombstones) over revision-graph tips. */
export function resolveParentHeadForRestore(
  appliedHead: NoteHead | null,
  historicalHead: NoteHead | null,
): NoteHead | null {
  if (appliedHead) return appliedHead;
  return historicalHead;
}

/** Verify each revision's parents appear earlier in the chain (single-parent linear history). */
export function validateLinearRevisionChain(revisions: NoteRevision[]): boolean {
  const byId = new Map(revisions.map((r) => [r.revisionId, r]));
  const ordered = sortRevisionsByAncestry(revisions);
  if (ordered.length !== revisions.length) return false;
  const seen = new Set<string>();

  for (const revision of ordered) {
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

export function assertRestorePathsAvailable(
  restoringNoteId: string,
  paths: Iterable<string>,
  occupantNoteIdForPath: (path: string) => string | null | undefined,
): void {
  for (const path of paths) {
    assertRestorePathAvailable(restoringNoteId, path, occupantNoteIdForPath(path));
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