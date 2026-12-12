import type { NoteHead, RevisionCapableVaultStorage } from "@/types/vault";
import type { MergeRevisionCommit } from "@/lib/vault/revision-cas";
import {
  guaranteedUniqueConflictCopyPath,
  resolveHostedCopyDestination,
} from "@/lib/vault/client/import-conflict-path";
import { findHeadRevision } from "@/lib/vault/note-revision-engine";
import { activeBranchTips } from "@/lib/vault/revision-ancestry";
import { normalizeVaultPath } from "@/lib/vault/paths";

export type ConflictResolutionKind =
  | "keep_local"
  | "accept_remote"
  | "manual_merge"
  | "keep_both";

export type ResolveBranchConflictInput = {
  noteId: string;
  branchRevisionId: string;
  kind: ConflictResolutionKind;
  /** Required when kind is manual_merge. */
  mergedMarkdown?: string;
};

export type ResolvePathCollisionInput = {
  path: string;
  orphanNoteId: string;
  orphanRevisionId: string;
  kind: "accept_remote" | "keep_both";
};

function sortedMergeParents(headRevisionId: string, branchRevisionId: string): string[] {
  return [headRevisionId, branchRevisionId].sort((a, b) => a.localeCompare(b));
}

export async function resolveBranchConflict(
  storage: RevisionCapableVaultStorage,
  userId: string,
  input: ResolveBranchConflictInput,
): Promise<NoteHead> {
  const applied = await storage.getNoteHeadById(userId, input.noteId);
  if (!applied?.currentRevisionId) {
    throw new Error("conflict_missing_applied_head");
  }
  if (applied.currentRevisionId === input.branchRevisionId) {
    throw new Error("conflict_branch_already_head");
  }
  const branch = await storage.getRevision(userId, input.branchRevisionId);
  if (!branch || branch.noteId !== input.noteId) {
    throw new Error("conflict_branch_revision_not_found");
  }

  const parents = sortedMergeParents(applied.currentRevisionId, input.branchRevisionId);

  if (input.kind === "keep_local") {
    const headMarkdown =
      (await storage.read(userId, applied.path)) ?? branch.markdown;
    const commit: MergeRevisionCommit = {
      noteId: input.noteId,
      path: applied.path,
      parentRevisionIds: parents,
      noteContent: headMarkdown,
      revisionMarkdown: headMarkdown,
      meta: {
        conflictResolution: "keep_local",
        resolvedBranchRevisionId: input.branchRevisionId,
      },
    };
    return storage.commitMergeRevision(userId, commit);
  }

  if (input.kind === "accept_remote") {
    const targetPath = normalizeVaultPath(branch.path);
    const occupant = await storage.getNoteHead(userId, targetPath);
    if (occupant && occupant.noteId !== input.noteId && !occupant.deleted) {
      throw new Error("conflict_accept_remote_path_blocked");
    }
    const commit: MergeRevisionCommit = {
      noteId: input.noteId,
      path: targetPath,
      parentRevisionIds: parents,
      noteContent: branch.markdown,
      revisionMarkdown: branch.markdown,
      meta: {
        conflictResolution: "accept_remote",
        resolvedBranchRevisionId: input.branchRevisionId,
      },
    };
    return storage.commitMergeRevision(userId, commit);
  }

  if (input.kind === "manual_merge") {
    if (typeof input.mergedMarkdown !== "string") {
      throw new Error("conflict_manual_merge_requires_body");
    }
    const commit: MergeRevisionCommit = {
      noteId: input.noteId,
      path: applied.path,
      parentRevisionIds: parents,
      noteContent: input.mergedMarkdown,
      revisionMarkdown: input.mergedMarkdown,
      meta: {
        conflictResolution: "manual_merge",
        resolvedBranchRevisionId: input.branchRevisionId,
      },
    };
    return storage.commitMergeRevision(userId, commit);
  }

  if (input.kind === "keep_both") {
    const headMarkdown =
      (await storage.read(userId, applied.path)) ?? branch.markdown;
    const hosted = await resolveHostedCopyDestination(
      storage,
      userId,
      applied.path,
      branch.markdown,
    );
    if (hosted.action !== "write") {
      throw new Error("conflict_keep_both_no_safe_path");
    }
    await storage.write(userId, hosted.path, branch.markdown);
    const commit: MergeRevisionCommit = {
      noteId: input.noteId,
      path: applied.path,
      parentRevisionIds: parents,
      noteContent: headMarkdown,
      revisionMarkdown: headMarkdown,
      meta: {
        conflictResolution: "keep_both",
        resolvedBranchRevisionId: input.branchRevisionId,
        forkedCopyPath: hosted.path,
      },
    };
    return storage.commitMergeRevision(userId, commit);
  }

  throw new Error("conflict_unknown_resolution_kind");
}

export async function resolvePathCollision(
  storage: RevisionCapableVaultStorage,
  userId: string,
  input: ResolvePathCollisionInput,
): Promise<NoteHead | null> {
  const orphan = await storage.getRevision(userId, input.orphanRevisionId);
  if (!orphan || orphan.noteId !== input.orphanNoteId) {
    throw new Error("conflict_orphan_revision_not_found");
  }
  const path = normalizeVaultPath(input.path);
  const localHead = await storage.getNoteHead(userId, path);
  if (!localHead || localHead.noteId === input.orphanNoteId) {
    throw new Error("conflict_path_collision_resolved_or_missing");
  }

  if (input.kind === "keep_both") {
    const hosted = await resolveHostedCopyDestination(
      storage,
      userId,
      path,
      orphan.markdown,
    );
    if (hosted.action !== "write") {
      throw new Error("conflict_keep_both_no_safe_path");
    }
    await storage.write(userId, hosted.path, orphan.markdown);
    const localBody = (await storage.read(userId, path)) ?? "";
  const parents =
      localHead.currentRevisionId != null
        ? sortedMergeParents(localHead.currentRevisionId, input.orphanRevisionId)
        : [input.orphanRevisionId];
    await storage.commitMergeRevision(userId, {
      noteId: localHead.noteId,
      path: localHead.path,
      parentRevisionIds: parents,
      noteContent: localBody,
      revisionMarkdown: localBody,
      meta: {
        conflictResolution: "path_collision_keep_both",
        orphanNoteId: input.orphanNoteId,
        orphanRevisionId: input.orphanRevisionId,
        forkedCopyPath: hosted.path,
      },
    });
    return storage.getNoteHead(userId, hosted.path);
  }

  if (input.kind === "accept_remote") {
    const localBody = (await storage.read(userId, path)) ?? "";
    const hosted = await resolveHostedCopyDestination(storage, userId, path, localBody);
    let displacedCopyPath: string | undefined;
    if (hosted.action === "write") {
      await storage.moveNote(userId, path, hosted.path);
      displacedCopyPath = hosted.path;
    } else if (hosted.action === "skip" && hosted.reason === "already_imported") {
      await storage.delete(userId, path);
    } else if (hosted.action === "skip" && hosted.reason === "no_safe_path") {
      const fallback = guaranteedUniqueConflictCopyPath(path);
      await storage.write(userId, fallback, localBody);
      await storage.delete(userId, path);
      displacedCopyPath = fallback;
    } else {
      throw new Error("conflict_accept_remote_path_blocked");
    }
    const commit: MergeRevisionCommit = {
      noteId: input.orphanNoteId,
      path,
      parentRevisionIds: orphan.parentRevisionIds.length > 0 ? [...orphan.parentRevisionIds] : [],
      noteContent: orphan.markdown,
      revisionMarkdown: orphan.markdown,
      meta: {
        conflictResolution: "path_collision_accept_remote",
        displacedLocalNoteId: localHead.noteId,
        displacedCopyPath,
        orphanRevisionId: input.orphanRevisionId,
      },
    };
    return storage.commitMergeRevision(userId, commit);
  }

  throw new Error("conflict_unknown_path_resolution");
}

/** After resolution, branch tips should be empty for the affected note. */
export async function noteHasUnresolvedBranches(
  storage: RevisionCapableVaultStorage,
  userId: string,
  noteId: string,
): Promise<boolean> {
  const applied = await storage.getNoteHeadById(userId, noteId);
  const revisions = await storage.listRevisions(userId, noteId);
  const tips = activeBranchTips(revisions, applied?.currentRevisionId ?? null);
  if (tips.length > 0) return true;
  const head = findHeadRevision(revisions, {
    preferredRevisionId: applied?.currentRevisionId ?? null,
  });
  return head != null && head.revisionId !== applied?.currentRevisionId;
}