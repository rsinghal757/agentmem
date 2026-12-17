"use client";

import { useCallback, useEffect, useState } from "react";
import {
  agentEditDisplayFailed,
  canUndoAgentEdit,
  resolveAgentEditContents,
  undoAgentEdit,
  type AgentEditAuditEntry,
} from "@/lib/agent/agent-edit-audit";
import {
  AGENT_EDIT_UNDO_RESTORED_MESSAGE,
  AGENT_EDIT_UNDO_RESTORING_MESSAGE,
  e2eAgentEditUndoDelay,
} from "@/lib/agent/agent-edit-undo-ui";
import { getAgentEditAuditStore } from "@/lib/vault/agent-audit-indexeddb";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { Button } from "@/components/ui/button";
import { VaultLockedError } from "@/lib/crypto/vault-session";

export function AgentEditAuditPanel() {
  const { userId, mode: vaultMode } = useVaultMode();
  const [entries, setEntries] = useState<AgentEditAuditEntry[]>([]);
  const [statusById, setStatusById] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    if (!userId || vaultMode !== "local") {
      setEntries([]);
      return;
    }
    const rows = await getAgentEditAuditStore().listForUser(userId, 20);
    setEntries(rows);
  }, [userId, vaultMode]);

  useEffect(() => {
    void Promise.resolve().then(() => refresh());
  }, [refresh]);

  if (vaultMode !== "local") {
    return (
      <p className="text-[13px] text-[var(--text-faint)]">
        Edit audit history is stored locally with your IndexedDB vault.
      </p>
    );
  }

  if (entries.length === 0) {
    return (
      <p className="text-[13px] text-[var(--text-faint)]">
        No agent edits recorded on this device yet.
      </p>
    );
  }

  return (
    <ul className="space-y-2 text-[12px]">
      {entries.map((entry) => {
        const status = statusById[entry.id];
        const undoBusy = status === AGENT_EDIT_UNDO_RESTORING_MESSAGE;
        const undoDone = status === AGENT_EDIT_UNDO_RESTORED_MESSAGE;
        return (
          <li
            key={entry.id}
            className="sq-card border border-border px-3 py-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-[var(--text-strong)]">
                {entry.path}
              </span>
              <span
                className={
                  agentEditDisplayFailed(entry)
                    ? "text-[10px] font-medium text-destructive"
                    : "text-[10px] text-[var(--text-faint)]"
                }
              >
                {agentEditDisplayFailed(entry)
                  ? entry.failureMessage ?? entry.diffSummary
                  : entry.diffSummary}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {entry.toolName} · {entry.executionStatus ?? "succeeded"} ·{" "}
              {entry.approvalStatus}{" "}
              · {entry.reason}
            </p>
            {status ? (
              <p
                className="mt-1 text-[11px] text-[var(--text-faint)]"
                data-testid={
                  undoDone ? "agent-edit-undo-restored" : undefined
                }
              >
                {status}
              </p>
            ) : null}
            {canUndoAgentEdit(entry) && !undoDone ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                disabled={undoBusy}
                onClick={() => {
                  if (!userId || undoBusy) {
                    return;
                  }
                  const storage = getClientVaultStorage();
                  void (async () => {
                    const resolved = await resolveAgentEditContents(
                      entry,
                      storage,
                      userId,
                    );
                    if (resolved.status === "locked") {
                      setStatusById((prev) => ({
                        ...prev,
                        [entry.id]: "Unlock the vault to undo this edit.",
                      }));
                      return;
                    }
                    try {
                      setStatusById((prev) => ({
                        ...prev,
                        [entry.id]: AGENT_EDIT_UNDO_RESTORING_MESSAGE,
                      }));
                      // Test-only delay (NEXT_PUBLIC_E2E_UNDO_DELAY_MS); no-op otherwise.
                      await e2eAgentEditUndoDelay();
                      await undoAgentEdit(entry, storage, userId);
                      setStatusById((prev) => ({
                        ...prev,
                        [entry.id]: AGENT_EDIT_UNDO_RESTORED_MESSAGE,
                      }));
                      await refresh();
                    } catch (error) {
                      const locked = error instanceof VaultLockedError;
                      setStatusById((prev) => ({
                        ...prev,
                        [entry.id]: locked
                          ? "Unlock the vault to undo this edit."
                          : error instanceof Error
                            ? error.message
                            : "Undo failed",
                      }));
                    }
                  })();
                }}
              >
                Undo (restore previous)
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
