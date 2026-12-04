"use client";

import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PendingWriteApproval } from "@/lib/agent/client-vault-tool-handler";

export function AgentLocalWriteApproval({
  pending,
  onApprove,
  onDeny,
}: {
  pending: PendingWriteApproval;
  onApprove: () => void;
  onDeny: () => void;
}) {
  return (
    <div className="sq-card mb-2 border border-[color-mix(in_oklab,var(--brand),transparent_50%)] bg-[var(--surface-sunken)] p-2.5 text-[12px]">
      <div className="flex items-start gap-2">
        <ShieldAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--brand-deep)]"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[var(--text-strong)]">
            Approve overwrite of {pending.path}?
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-faint)]">
            {pending.reason} · {pending.diffSummary}
          </p>
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onDeny}>
          Deny
        </Button>
        <Button type="button" size="sm" onClick={onApprove}>
          Approve update
        </Button>
      </div>
    </div>
  );
}