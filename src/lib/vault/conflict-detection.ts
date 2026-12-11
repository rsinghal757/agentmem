import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { activeBranchTips } from "@/lib/vault/revision-ancestry";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { findHeadRevision } from "@/lib/vault/note-revision-engine";

export type NoteBranchConflictV1 = {
  kind: "branch";
  noteId: string;
  path: string;
  headRevisionId: string;
  branchRevisionId: string;
  headMarkdown: string;
  branchMarkdown: string;
  headOperation: NoteRevision["operation"];
  branchOperation: NoteRevision["operation"];
};

export type PathCollisionConflictV1 = {
  kind: "path_collision";
  path: string;
  localNoteId: string;
  localHeadRevisionId: string | null;
  orphanNoteId: string;
  orphanRevisionId: string;
};

export type VaultConflictV1 = NoteBranchConflictV1 | PathCollisionConflictV1;

async function resolveLiveMarkdown(
  storage: RevisionCapableVaultStorage,
  userId: string,
  head: NoteHead,
): Promise<string> {
  if (head.deleted) {
    const rev = head.currentRevisionId
      ? await storage.getRevision(userId, head.currentRevisionId)
      : null;
    return rev?.markdown ?? "";
  }
  return (await storage.read(userId, head.path)) ?? "";
}

export async function listNoteBranchConflicts(
  storage: RevisionCapableVaultStorage,
  userId: string,
  noteId: string,
): Promise<NoteBranchConflictV1[]> {
  const applied = await storage.getNoteHeadById(userId, noteId);
  if (!applied?.currentRevisionId) return [];
  const revisions = await storage.listRevisions(userId, noteId);
  const tips = activeBranchTips(revisions, applied.currentRevisionId);
  if (tips.length === 0) return [];

  const headRevision =
    (await storage.getRevision(userId, applied.currentRevisionId)) ??
  findHeadRevision(revisions, { preferredRevisionId: applied.currentRevisionId });

  const headMarkdown = await resolveLiveMarkdown(storage, userId, applied);

  const conflicts: NoteBranchConflictV1[] = [];
  for (const tip of tips) {
    conflicts.push({
      kind: "branch",
      noteId,
      path: applied.path,
      headRevisionId: applied.currentRevisionId,
      branchRevisionId: tip.revisionId,
      headMarkdown,
      branchMarkdown: tip.markdown,
      headOperation: headRevision?.operation ?? "update",
      branchOperation: tip.operation,
    });
  }
  return conflicts;
}

function pathCollisionMarkedResolved(
  allRevisions: NoteRevision[],
  orphanRevisionId: string,
): boolean {
  return allRevisions.some((revision) => {
    if (revision.operation !== "merge") return false;
    const meta = revision.meta;
    if (!meta) return false;
    if (meta.orphanRevisionId === orphanRevisionId) return true;
    if (meta.resolvedBranchRevisionId === orphanRevisionId) return true;
    return false;
  });
}

export async function listPathCollisionConflicts(
  storage: RevisionCapableVaultStorage,
  userId: string,
): Promise<PathCollisionConflictV1[]> {
  const all = await storage.listAllRevisionsForUser(userId);
  const heads = await storage.listNoteHeads(userId);
  const liveByPath = new Map<string, NoteHead>();
  for (const head of heads) {
    liveByPath.set(normalizeVaultPath(head.path), head);
  }

  const seen = new Set<string>();
  const results: PathCollisionConflictV1[] = [];

  for (const revision of all) {
    if (revision.operation !== "create" && revision.parentRevisionIds.length > 0) {
      continue;
    }
    const path = normalizeVaultPath(revision.path);
    const occupant = liveByPath.get(path);
    if (!occupant || occupant.noteId === revision.noteId) continue;
    if (pathCollisionMarkedResolved(all, revision.revisionId)) continue;
    const key = `${path}\0${revision.noteId}\0${revision.revisionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      kind: "path_collision",
      path,
      localNoteId: occupant.noteId,
      localHeadRevisionId: occupant.currentRevisionId,
      orphanNoteId: revision.noteId,
      orphanRevisionId: revision.revisionId,
    });
  }

  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export async function listVaultConflicts(
  storage: RevisionCapableVaultStorage,
  userId: string,
): Promise<VaultConflictV1[]> {
  const divergenceNoteIds = new Set<string>();
  const all = await storage.listAllRevisionsForUser(userId);
  const byNote = new Map<string, NoteRevision[]>();
  for (const revision of all) {
    const list = byNote.get(revision.noteId) ?? [];
    list.push(revision);
    byNote.set(revision.noteId, list);
  }
  for (const noteId of byNote.keys()) {
    const applied = await storage.getNoteHeadById(userId, noteId);
    const tips = activeBranchTips(
      byNote.get(noteId) ?? [],
      applied?.currentRevisionId ?? null,
    );
    if (tips.length > 0) divergenceNoteIds.add(noteId);
  }

  const branchConflicts: VaultConflictV1[] = [];
  for (const noteId of [...divergenceNoteIds].sort()) {
    branchConflicts.push(...(await listNoteBranchConflicts(storage, userId, noteId)));
  }
  const pathConflicts = await listPathCollisionConflicts(storage, userId);
  return [...branchConflicts, ...pathConflicts];
}