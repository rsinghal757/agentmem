import {
  buildLineDiffSummary,
  extractAuditPathFromTool,
  type AgentEditApprovalStatus,
  type AgentEditAuditEntry,
  type AgentEditExecutionStatus,
} from "./agent-edit-audit";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import { vaultToolMutatesStorage } from "@/lib/vault/vault-tool-names";
import { getAgentEditAuditStore } from "@/lib/vault/agent-audit-indexeddb";
import { interpretVaultMutationOutput } from "./mutation-outcome";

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
  executionError?: string | null;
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

  let executionStatus: AgentEditExecutionStatus = "succeeded";
  let failureMessage: string | null = null;
  let nextContent = options.nextContent;
  let diffSummary: string;

  if (options.executionError) {
    executionStatus = "failed";
    failureMessage = options.executionError;
    nextContent = null;
    diffSummary = "Edit failed — no changes persisted";
  } else {
    const outcome = interpretVaultMutationOutput(
      options.toolName,
      options.output,
    );
    if (!outcome.persisted) {
      executionStatus = "failed";
      failureMessage = outcome.errorMessage ?? "Edit did not persist";
      nextContent = null;
      diffSummary = failureMessage;
    } else {
      diffSummary = buildLineDiffSummary(
        options.previousContent,
        nextContent,
      );
    }
  }

  const entry: AgentEditAuditEntry = {
    id: crypto.randomUUID(),
    userId: options.userId,
    threadId: options.threadId,
    toolCallId: options.toolCallId,
    toolName: options.toolName,
    path,
    reason: options.reason,
    previousContent: options.previousContent,
    nextContent,
    diffSummary,
    approvalStatus: options.approvalStatus,
    executionStatus,
    failureMessage,
    createdAt: Date.now(),
  };
  try {
    await getAgentEditAuditStore().append(entry);
  } catch (error) {
    console.warn(
      "[agent-edit-audit] append failed (mutation result unchanged)",
      error,
    );
  }
  return entry;
}