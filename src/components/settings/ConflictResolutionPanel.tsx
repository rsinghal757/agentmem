"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { VaultConflictV1 } from "@/lib/vault/conflict-detection";
import {
  fetchVaultConflicts,
  resolveClientBranchConflict,
  resolveClientPathCollision,
} from "@/lib/vault/client/conflict-resolution-client";
import { useVaultMode } from "@/lib/vault/client/vault-mode-context";
import { summarizeSyncDivergence } from "@/lib/nostr/sync/sync-divergence";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";

function displayBody(markdown: string, locked: boolean): string {
  if (locked && isEncryptedNoteEnvelope(markdown)) {
    return "(Unlock vault to preview encrypted content)";
  }
  if (isEncryptedNoteEnvelope(markdown)) {
    return "(Encrypted revision — unlock to compare)";
  }
  return markdown;
}

export type ConflictResolutionPanelProps = {
  /** When set, only show conflicts for this note id. */
  filterNoteId?: string;
  onResolved?: () => void;
};

export function ConflictResolutionPanel({ filterNoteId, onResolved }: ConflictResolutionPanelProps) {
  const { userId } = useVaultMode();
  const [conflicts, setConflicts] = useState<VaultConflictV1[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mergeDraft, setMergeDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const locked =
    getVaultKeySession().isEncryptionEnabled() && getVaultKeySession().getUnlocked() == null;

  const reload = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    setError(null);
    try {
      const list = await fetchVaultConflicts(userId);
      setConflicts(
        filterNoteId ? list.filter((c) => "noteId" in c && c.noteId === filterNoteId) : list,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load conflicts");
    } finally {
      setLoading(false);
    }
  }, [userId, filterNoteId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!userId) return null;

  const branchConflicts = conflicts.filter((c) => c.kind === "branch");
  const pathConflicts = conflicts.filter((c) => c.kind === "path_collision");

  if (!loading && conflicts.length === 0) return null;

  return (
    <div
      className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm space-y-3"
      data-testid="conflict-resolution-panel"
    >
      <div>
        <p className="font-medium text-amber-950 dark:text-amber-100">Unresolved conflicts</p>
        <p className="text-xs text-muted-foreground">
          Compare branches and choose how to merge. Resolutions publish merge revisions to relays when
          sync is enabled.
        </p>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {loading ? <p className="text-xs text-muted-foreground">Loading conflicts…</p> : null}

      {branchConflicts.map((conflict) => {
        const key = `${conflict.noteId}:${conflict.branchRevisionId}`;
        return (
          <div key={key} className="space-y-2 rounded border border-border/60 bg-card/80 p-2">
            <p className="font-medium">{conflict.path}</p>
            <div className="grid gap-2 md:grid-cols-2">
              <p className="text-xs">
                <span className="font-medium">Current head</span>
                <span
                  className="mt-1 block max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-[11px]"
                  data-testid="conflict-head-body"
                >
                  {displayBody(conflict.headMarkdown, locked)}
                </span>
              </p>
              <p className="text-xs">
                <span className="font-medium">Other branch</span>
                <span
                  className="mt-1 block max-h-40 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-[11px]"
                  data-testid="conflict-branch-body"
                >
                  {displayBody(conflict.branchMarkdown, locked)}
                </span>
              </p>
            </div>
            <Textarea
              className="min-h-[80px] font-mono text-xs"
              placeholder="Custom merged markdown (Edit & Merge)"
              value={mergeDraft[key] ?? ""}
              onChange={(e) =>
                setMergeDraft((prev) => ({ ...prev, [key]: e.target.value }))
              }
              disabled={locked}
            />
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["keep_local", "Keep local"],
                  ["accept_remote", "Accept remote"],
                  ["keep_both", "Keep both"],
                ] as const
              ).map(([kind, label]) => (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || locked}
                  onClick={() => {
                    setBusy(true);
                    void resolveClientBranchConflict({
                      userId,
                      noteId: conflict.noteId,
                      branchRevisionId: conflict.branchRevisionId,
                      kind,
                    })
                      .then(() => reload())
                      .then(() => onResolved?.())
                      .catch((e) =>
                        setError(e instanceof Error ? e.message : "Resolution failed"),
                      )
                      .finally(() => setBusy(false));
                  }}
                >
                  {label}
                </Button>
              ))}
              <Button
                type="button"
                size="sm"
                disabled={busy || locked || !(mergeDraft[key] ?? "").trim()}
                onClick={() => {
                  setBusy(true);
                  void resolveClientBranchConflict({
                    userId,
                    noteId: conflict.noteId,
                    branchRevisionId: conflict.branchRevisionId,
                    kind: "manual_merge",
                    mergedMarkdown: mergeDraft[key],
                  })
                    .then(() => reload())
                    .then(() => onResolved?.())
                    .catch((e) =>
                      setError(e instanceof Error ? e.message : "Resolution failed"),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                Edit &amp; merge
              </Button>
            </div>
          </div>
        );
      })}

      {pathConflicts.map((conflict) => (
        <div
          key={`${conflict.path}:${conflict.orphanNoteId}`}
          className="space-y-2 rounded border border-border/60 bg-card/80 p-2"
        >
          <p className="font-medium">Path collision: {conflict.path}</p>
          <p className="text-xs text-muted-foreground">
            Two different notes share this path. Keep both saves a copy; Accept remote promotes the
            inbound note to this path and moves your local note aside.
          </p>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ["keep_both", "Keep both"],
                ["accept_remote", "Accept remote"],
              ] as const
            ).map(([kind, label]) => (
              <Button
                key={kind}
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || locked}
                onClick={() => {
                  setBusy(true);
                  void resolveClientPathCollision(userId, {
                    path: conflict.path,
                    orphanNoteId: conflict.orphanNoteId,
                    orphanRevisionId: conflict.orphanRevisionId,
                    kind,
                  })
                    .then(() => reload())
                    .then(() => onResolved?.())
                    .catch((e) =>
                      setError(e instanceof Error ? e.message : "Resolution failed"),
                    )
                    .finally(() => setBusy(false));
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export async function countArchivedBranches(userId: string): Promise<number> {
  const storage = getClientVaultStorage();
  if (!isRevisionCapableStorage(storage)) return 0;
  const summary = await summarizeSyncDivergence(storage, userId);
  return summary.archivedBranchCount;
}