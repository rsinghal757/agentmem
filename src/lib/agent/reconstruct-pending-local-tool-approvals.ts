import { isToolUIPart, type UIMessage } from "ai";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import type { VaultStorage } from "@/types/vault";
import { shouldDeferLocalVaultToolExecution } from "./local-tool-approval";
import {
  describePendingLocalToolApproval,
  isDeferredLocalApprovalTool,
  type PendingLocalToolApproval,
} from "./pending-local-tool-approval";
import { parseToolCallOrigin, stripToolCallOrigin } from "./tool-call-origin";
import {
  customLocalApprovalApplies,
  sdkOwnsToolApprovalLifecycle,
} from "./approval-reconciliation";

function toolPartHasTerminalOutput(part: {
  state?: string;
  output?: unknown;
  errorText?: string;
}): boolean {
  return (
    part.state === "output-available" ||
    part.state === "output-error" ||
    part.output !== undefined ||
    part.errorText !== undefined
  );
}

/** Restore delete/link approval cards from persisted chat history (no writes). */
export async function reconstructPendingLocalToolApprovalsFromMessages(options: {
  messages: UIMessage[];
  threadId: string;
  userId: string;
  policy: AgentPermissionPolicy;
  storage: VaultStorage;
}): Promise<PendingLocalToolApproval[]> {
  const pending: PendingLocalToolApproval[] = [];

  for (const message of options.messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part)) {
        continue;
      }
      const rawName = part.type.replace(/^tool-/, "");
      if (!isDeferredLocalApprovalTool(rawName)) {
        continue;
      }
      const toolName = rawName;
      if (toolPartHasTerminalOutput(part)) {
        continue;
      }
      if (sdkOwnsToolApprovalLifecycle(options.messages, part.toolCallId)) {
        continue;
      }
      if (!customLocalApprovalApplies(options.messages, part.toolCallId)) {
        continue;
      }
      const bareInput = stripToolCallOrigin(part.input);
      const deferral = await shouldDeferLocalVaultToolExecution({
        toolName,
        toolCallId: part.toolCallId,
        input: bareInput,
        messages: options.messages,
        policy: options.policy,
        userId: options.userId,
        storage: options.storage,
      });
      if (!deferral.defer) {
        continue;
      }
      const origin = parseToolCallOrigin(part.input);
      pending.push({
        threadId: options.threadId,
        toolCallId: part.toolCallId,
        toolName,
        originVaultMode: origin?.vaultMode ?? null,
        originUserId: origin?.userId ?? options.userId,
        originVaultCacheKey: origin?.vaultCacheKey ?? "",
        input: part.input,
        reason: deferral.reason ?? "Approval required",
        detail: describePendingLocalToolApproval(toolName, part.input),
      });
    }
  }

  return pending;
}