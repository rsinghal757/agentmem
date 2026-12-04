import type { VaultSearchDocument } from "./types";

export interface RebuildIndexSnapshot {
  contentHash: string;
  updatedAt: number;
  /** Index generation observed when the rebuild content snapshot was taken. */
  indexVersion: number;
}

export function acceptIncrementalIndexWrite(
  existing: VaultSearchDocument | null,
  incoming: VaultSearchDocument,
): boolean {
  if (!existing) return true;
  if (existing.updatedAt > incoming.updatedAt) return false;
  if (
    existing.updatedAt === incoming.updatedAt &&
    existing.contentHash === incoming.contentHash
  ) {
    return false;
  }
  return true;
}

export function acceptRebuildIndexWrite(
  existing: VaultSearchDocument | null,
  incoming: VaultSearchDocument,
  snapshot: RebuildIndexSnapshot,
): boolean {
  if (!existing) return true;
  if (existing.contentHash !== snapshot.contentHash) return false;
  if (existing.updatedAt > snapshot.updatedAt) return false;
  if (
    existing.updatedAt === snapshot.updatedAt &&
    existing.indexVersion > snapshot.indexVersion
  ) {
    return false;
  }
  return true;
}

export function nextIncrementalIndexVersion(existing: VaultSearchDocument | null): number {
  return (existing?.indexVersion ?? 0) + 1;
}