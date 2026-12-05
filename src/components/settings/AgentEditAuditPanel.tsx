"use client";

import { useCallback, useEffect, useState } from "react";
import {
  agentEditDisplayFailed,
  canUndoAgentEdit,
  type AgentEditAuditEntry,
} from "@/lib/agent/agent-edit-audit";
import { getAgentEditAuditStore } from "@/lib/vault/agent-audit-indexeddb";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { useVaultMode } from "@/components/workspace/VaultModeProvider";
import { Button } from "@/components/ui/button";

export function AgentEditAuditPanel() {
  const { userId, mode: vaultMode } = useVaultMode();
  const [entries, setEntries] = useState<AgentEditAuditEntry[]>([]);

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
      {entries.map((entry) => (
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
          {canUndoAgentEdit(entry) ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-2"
              onClick={() => {
                if (!userId) {
                  return;
                }
                void getClientVaultStorage()
                  .write(userId, entry.path, entry.previousContent ?? "")
                  .then(() => refresh());
              }}
            >
              Undo (restore previous)
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}