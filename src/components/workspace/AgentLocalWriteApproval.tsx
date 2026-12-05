"use client";

import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingWriteApproval } from "@/lib/agent/client-vault-tool-handler";
import {
  canExecutePendingWriteApproval,
  type VaultSessionContext,
} from "@/lib/agent/tool-call-origin";

export function AgentLocalWriteApproval({
  pending,
  vaultSession,
  onApprove,
  onDeny,
}: {
  pending: PendingWriteApproval;
  vaultSession: VaultSessionContext;
  onApprove: () => void;
  onDeny: () => void;
}) {
  const execCheck = canExecutePendingWriteApproval(pending, vaultSession);
  const expired = !execCheck.ok;

  return (
    <div className="sq-card mb-2 border border-[color-mix(in_oklab,var(--brand),transparent_50%)] bg-[var(--surface-sunken)] p-2.5 text-[12px]">
      <div className="flex items-start gap-2">
        <ShieldAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand-deep)]"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[var(--text-strong)]">
            {expired
              ? `Overwrite approval expired for ${pending.path}`
              : `Approve overwrite of ${pending.path}?`}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-faint)]">
            {expired
              ? execCheck.reason
              : `${pending.reason} · ${pending.diffSummary}`}
          </p>
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDeny}>
          {expired ? "Dismiss" : "Deny"}
        </Button>
        {!expired ? (
          <Button type="button" size="sm" onClick={onApprove}>
            Approve update
          </Button>
        ) : null}
      </div>
    </div>
  );
}