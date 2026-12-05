"use client";

import { isToolUIPart } from "ai";
import type { UIMessage } from "ai";
import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

interface ToolApprovalCardProps {
  part: UIMessage["parts"][number] & {
    state: "approval-requested";
    approval: { id: string };
  };
  toolLabel: string;
  detail?: string;
  onApprove: (approvalId: string) => void;
  onDeny: (approvalId: string) => void;
  className?: string;
}

export function ToolApprovalCard({
  part,
  toolLabel,
  detail,
  onApprove,
  onDeny,
  className,
}: ToolApprovalCardProps) {
  if (!isToolUIPart(part) || part.state !== "approval-requested") {
    return null;
  }

  const approvalId = part.approval.id;

  return (
    <div
      className={cn(
        "sq-card border border-[color-mix(in_oklab,var(--destructive),transparent_55%)] bg-[var(--surface-sunken)] p-2.5 text-[12px]",
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <ShieldAlert
          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive"
          strokeWidth={1.5}
        />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-[var(--text-strong)]">
            Approve {toolLabel}?
          </p>
          {detail ? (
            <p className="mt-1 truncate font-mono text-[11px] text-[var(--text-muted)]">
              {detail}
            </p>
          ) : null}
          <p className="mt-1 text-[11px] leading-snug text-[var(--text-faint)]">
            Destructive or high-impact vault changes need your confirmation before
            they run.
          </p>
        </div>
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => onDeny(approvalId)}
        >
          Deny
        </Button>
        <Button type="button" size="sm" onClick={() => onApprove(approvalId)}>
          Approve
        </Button>
      </div>
    </div>
  );
}