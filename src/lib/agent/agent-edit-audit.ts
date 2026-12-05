import type { VaultToolName } from "@/lib/vault/vault-tool-names";

export type AgentEditApprovalStatus =
  | "not_required"
  | "pending"
  | "approved"
  | "denied";

export type AgentEditExecutionStatus = "succeeded" | "failed";

export interface AgentEditAuditEntry {
  id: string;
  userId: string;
  threadId: string | null;
  toolCallId: string;
  toolName: VaultToolName;
  path: string;
  reason: string;
  previousContent: string | null;
  nextContent: string | null;
  diffSummary: string;
  approvalStatus: AgentEditApprovalStatus;
  executionStatus?: AgentEditExecutionStatus;
  failureMessage?: string | null;
  createdAt: number;
}

export function canUndoAgentEdit(entry: AgentEditAuditEntry): boolean {
  const executionStatus = entry.executionStatus ?? "succeeded";
  return executionStatus === "succeeded" && entry.previousContent !== null;
}

export function agentEditDisplayFailed(entry: AgentEditAuditEntry): boolean {
  return (entry.executionStatus ?? "succeeded") === "failed";
}

export function buildLineDiffSummary(
  before: string | null,
  after: string | null,
): string {
  const beforeLines = (before ?? "").split("\n");
  const afterLines = (after ?? "").split("\n");
  const max = Math.max(beforeLines.length, afterLines.length);
  let changed = 0;
  for (let i = 0; i < max; i += 1) {
    if ((beforeLines[i] ?? "") !== (afterLines[i] ?? "")) {
      changed += 1;
    }
  }
  if (changed === 0) {
    return "No line changes";
  }
  const delta = afterLines.length - beforeLines.length;
  const deltaLabel =
    delta === 0 ? "" : delta > 0 ? `, ${delta} lines net added` : `, ${-delta} lines net removed`;
  return `${changed} line(s) differ${deltaLabel}`;
}

export function extractAuditPathFromTool(
  toolName: VaultToolName,
  input: unknown,
  output: unknown,
): string | null {
  const args = (input ?? {}) as Record<string, unknown>;
  const result = (output ?? {}) as Record<string, unknown>;
  if (typeof args.path === "string") {
    return args.path;
  }
  if (typeof args.fromPath === "string") {
    return args.fromPath;
  }
  if (typeof result.path === "string") {
    return result.path;
  }
  if (typeof result.fromPath === "string") {
    return result.fromPath;
  }
  return null;
}