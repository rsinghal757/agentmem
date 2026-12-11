"use client";

import type { NoteHead } from "@/types/vault";
import { getClientVaultStorage } from "./local-storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  listVaultConflicts,
  type VaultConflictV1,
} from "@/lib/vault/conflict-detection";
import {
  resolveBranchConflict,
  resolvePathCollision,
  type ConflictResolutionKind,
  type ResolvePathCollisionInput,
} from "@/lib/vault/conflict-resolution";
import { revalidateVaultCachesForPaths } from "./revalidate-vault-swr";
import { readOfflineVaultCacheKey } from "./vault-cache-key";
import { scheduleRelaySyncAfterRevision } from "./relay-sync-hook";

function revisionStorage() {
  const storage = getClientVaultStorage();
  if (!isRevisionCapableStorage(storage)) {
    throw new Error("local_vault_not_revision_capable");
  }
  return storage;
}

export async function fetchVaultConflicts(userId: string): Promise<VaultConflictV1[]> {
  return listVaultConflicts(revisionStorage(), userId);
}

export async function resolveClientBranchConflict(input: {
  userId: string;
  noteId: string;
  branchRevisionId: string;
  kind: ConflictResolutionKind;
  mergedMarkdown?: string;
}): Promise<NoteHead> {
  const storage = revisionStorage();
  const head = await resolveBranchConflict(storage, input.userId, {
    noteId: input.noteId,
    branchRevisionId: input.branchRevisionId,
    kind: input.kind,
    mergedMarkdown: input.mergedMarkdown,
  });
  if (head.currentRevisionId) {
    const revision = await storage.getRevision(input.userId, head.currentRevisionId);
    if (revision) scheduleRelaySyncAfterRevision(input.userId, revision);
  }
  const cacheKey = readOfflineVaultCacheKey();
  if (cacheKey) {
    await revalidateVaultCachesForPaths(cacheKey, [head.path]);
  }
  return head;
}

export async function resolveClientPathCollision(
  userId: string,
  payload: ResolvePathCollisionInput,
): Promise<NoteHead | null> {
  const storage = revisionStorage();
  const head = await resolvePathCollision(storage, userId, payload);
  const paths = [payload.path];
  const metaPath =
    head &&
    (payload.kind === "keep_both"
      ? (await storage.list(userId, "", true)).find((p) => p.includes("(hosted copy)"))
      : null);
  if (metaPath) paths.push(metaPath);
  const cacheKey = readOfflineVaultCacheKey();
  if (cacheKey) {
    await revalidateVaultCachesForPaths(cacheKey, paths);
  }
  return head;
}