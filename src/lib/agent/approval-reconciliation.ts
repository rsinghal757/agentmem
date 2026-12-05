import { isToolUIPart, type UIMessage } from "ai";
import { isVaultToolName } from "@/lib/vault/vault-tool-names";
import { vaultToolPartTerminalState } from "./local-tool-call-lifecycle";
import type { PendingLocalToolApproval } from "./pending-local-tool-approval";
import type { PendingWriteApproval } from "./client-vault-tool-handler";

export function findVaultToolPart(
  messages: UIMessage[],
  toolCallId: string,
):
  | (UIMessage["parts"][number] & {
      toolCallId: string;
      state?: string;
    })
  | null {
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (isToolUIPart(part) && part.toolCallId === toolCallId) {
        return part;
      }
    }
  }
  return null;
}

/** SDK approval flow owns this tool call (do not show duplicate local approval UI). */
export function sdkOwnsToolApprovalLifecycle(
  messages: UIMessage[],
  toolCallId: string,
): boolean {
  const part = findVaultToolPart(messages, toolCallId);
  if (!part || !isToolUIPart(part)) {
    return false;
  }
  if (part.state === "approval-requested" || part.state === "approval-responded") {
    return true;
  }
  return vaultToolPartTerminalState(part) === "terminal";
}

/** Custom local approval UI is appropriate only for unresolved non-SDK tool parts. */
export function customLocalApprovalApplies(
  messages: UIMessage[],
  toolCallId: string,
): boolean {
  const part = findVaultToolPart(messages, toolCallId);
  if (!part || !isToolUIPart(part)) {
    return false;
  }
  const toolName = part.type.replace(/^tool-/, "");
  if (!isVaultToolName(toolName)) {
    return false;
  }
  if (sdkOwnsToolApprovalLifecycle(messages, toolCallId)) {
    return false;
  }
  return vaultToolPartTerminalState(part) === "pending";
}

export function omitThreadPendingEntries<T extends { threadId: string }>(
  record: Record<string, T>,
  threadId: string,
): Record<string, T> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value.threadId !== threadId) {
      next[key] = value;
    }
  }
  return next;
}

export function reconcilePendingWriteApprovals(
  record: Record<string, PendingWriteApproval>,
  messages: UIMessage[],
  activeThreadId: string,
): Record<string, PendingWriteApproval> {
  const next: Record<string, PendingWriteApproval> = {};
  for (const [key, pending] of Object.entries(record)) {
    if (pending.threadId !== activeThreadId) {
      next[key] = pending;
      continue;
    }
    if (customLocalApprovalApplies(messages, pending.toolCallId)) {
      next[key] = pending;
    }
  }
  return next;
}

export function reconcilePendingLocalToolApprovals(
  record: Record<string, PendingLocalToolApproval>,
  messages: UIMessage[],
  activeThreadId: string,
): Record<string, PendingLocalToolApproval> {
  const next: Record<string, PendingLocalToolApproval> = {};
  for (const [key, pending] of Object.entries(record)) {
    if (pending.threadId !== activeThreadId) {
      next[key] = pending;
      continue;
    }
    if (customLocalApprovalApplies(messages, pending.toolCallId)) {
      next[key] = pending;
    }
  }
  return next;
}

const claimedToolCallExecutions = new Set<string>();

export function tryClaimToolCallExecution(toolCallId: string): boolean {
  if (claimedToolCallExecutions.has(toolCallId)) {
    return false;
  }
  claimedToolCallExecutions.add(toolCallId);
  return true;
}

export function hasClaimedToolCallExecution(toolCallId: string): boolean {
  return claimedToolCallExecutions.has(toolCallId);
}

export function releaseToolCallExecutionClaim(toolCallId: string): void {
  claimedToolCallExecutions.delete(toolCallId);
}

export function resetToolCallExecutionClaims(): void {
  claimedToolCallExecutions.clear();
}

export function countLiveCustomApprovals(
  messages: UIMessage[],
  toolCallIds: string[],
): number {
  return toolCallIds.filter((id) => customLocalApprovalApplies(messages, id)).length;
}