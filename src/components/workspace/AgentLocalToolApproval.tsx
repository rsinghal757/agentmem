"use client";

import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingLocalToolApproval } from "@/lib/agent/pending-local-tool-approval";
import {
  canExecutePendingLocalToolApproval,
  type VaultSessionContext,
} from "@/lib/agent/tool-call-origin";

export function AgentLocalToolApproval({
  pending,
  vaultSession,
  onApprove,
  onDeny,
}: {
  pending: PendingLocalToolApproval;
  vaultSession: VaultSessionContext;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const execCheck = canExecutePendingLocalToolApproval(pending, vaultSession);
  const expired = !execCheck.ok;
  const actionLabel =
    pending.toolName === "vault_delete" ? "delete" : "link notes";

  return (
    <div className="sq-card mb-2 border border-[color-mix(in_oklab,var(--destructive),transparent_55%)] bg-[var(--surface-sunken)] p-2.5 text-[12px]">
      <div className="flex items-start gap-2">
        <ShieldAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[var(--text-strong)]">
            {expired
              ? `Approval expired (${actionLabel})`
              : `Approve agent ${actionLabel}?`}
          </p>
          <p className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]">
            {pending.detail}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-faint)]">
            {expired ? execCheck.reason : pending.reason}
          </p>
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDeny}>
          {expired ? "Dismiss" : "Deny"}
        </Button>
        {!expired ? (
          <Button type="button" size="sm" onClick={onApprove}>
            Approve
          </Button>
        ) : null}
      </div>
    </div>
  );
}