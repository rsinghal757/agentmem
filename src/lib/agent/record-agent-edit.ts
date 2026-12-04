import {
  buildLineDiffSummary,
  extractAuditPathFromTool,
  type AgentEditApprovalStatus,
  type AgentEditAuditEntry,
} from "./agent-edit-audit";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import { vaultToolMutatesStorage } from "@/lib/vault/vault-tool-names";
import { getAgentEditAuditStore } from "@/lib/vault/agent-audit-indexeddb";

export async function recordAgentEditAudit(options: {
  userId: string;
  threadId: string | null;
  toolCallId: string;
  toolName: VaultToolName;
  input: unknown;
  output: unknown;
  previousContent: string | null;
  nextContent: string | null;
  reason: string;
  approvalStatus: AgentEditApprovalStatus;
}): Promise<AgentEditAuditEntry | null> {
  if (!vaultToolMutatesStorage(options.toolName)) {
    return null;
  }
  const path =
    extractAuditPathFromTool(
      options.toolName,
      options.input,
      options.output,
    ) ?? "unknown";
  const entry: AgentEditAuditEntry = {
    id: crypto.randomUUID(),
    userId: options.userId,
    threadId: options.threadId,
    toolCallId: options.toolCallId,
    toolName: options.toolName,
    path,
    reason: options.reason,
    previousContent: options.previousContent,
    nextContent: options.nextContent,
    diffSummary: buildLineDiffSummary(
      options.previousContent,
      options.nextContent,
    ),
    approvalStatus: options.approvalStatus,
    createdAt: Date.now(),
  };
  await getAgentEditAuditStore().append(entry);
  return entry;
}