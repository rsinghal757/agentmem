import { isToolUIPart, type UIMessage } from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { isVaultToolName } from "@/lib/vault/vault-tool-names";
import type { PendingWriteApproval } from "./client-vault-tool-handler";
import type { PendingLocalToolApproval } from "./pending-local-tool-approval";
import { vaultToolPartTerminalState } from "./local-tool-call-lifecycle";
import { parseToolCallOrigin, type AgentToolCallOrigin } from "./tool-call-origin";

function isUnresolvedVaultToolPart(part: {
  type: string;
  state?: string;
}): boolean {
  if (!part.type.startsWith("tool-")) {
    return false;
  }
  const toolName = part.type.replace(/^tool-/, "");
  if (!isVaultToolName(toolName)) {
    return false;
  }
  if (
    part.state === "approval-requested" ||
    part.state === "approval-responded" ||
    part.state === "input-available" ||
    part.state === "input-streaming"
  ) {
    return vaultToolPartTerminalState(part) !== "terminal";
  }
  return vaultToolPartTerminalState(part) === "pending";
}

function originFromMessages(messages: UIMessage[]): AgentToolCallOrigin | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== "assistant") {
      continue;
    }
    for (let j = message.parts.length - 1; j >= 0; j -= 1) {
      const part = message.parts[j];
      if (!isToolUIPart(part) || !isUnresolvedVaultToolPart(part)) {
        continue;
      }
      const origin = parseToolCallOrigin(part.input);
      if (origin) {
        return origin;
      }
    }
  }
  return null;
}

function originFromApprovalId(
  messages: UIMessage[],
  approvalId: string,
): AgentToolCallOrigin | null {
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part)) {
        continue;
      }
      const approval = part.approval as { id?: string } | undefined;
      if (approval?.id !== approvalId) {
        continue;
      }
      return parseToolCallOrigin(part.input);
    }
  }
  return null;
}

function modeFromPendingMaps(
  pendingWrites: Record<string, PendingWriteApproval>,
  pendingLocals: Record<string, PendingLocalToolApproval>,
): VaultPersistenceMode | null {
  for (const pending of Object.values(pendingLocals)) {
    if (pending.originVaultMode) {
      return pending.originVaultMode;
    }
  }
  for (const pending of Object.values(pendingWrites)) {
    if (pending.originVaultMode) {
      return pending.originVaultMode;
    }
  }
  return null;
}

export type DeriveChatRequestVaultModeOptions = {
  uiVaultMode: VaultPersistenceMode;
  pendingWriteApprovals?: Record<string, PendingWriteApproval>;
  pendingLocalToolApprovals?: Record<string, PendingLocalToolApproval>;
  /** When approving/denying, prefer the tool part tied to this SDK approval id. */
  approvalId?: string;
};

/**
 * Resolve the vault mode for the in-flight chat request (continuation + local tools).
 * Never assumes hosted when the UI or persisted thread indicates local work.
 */
export function deriveChatRequestVaultMode(
  messages: UIMessage[],
  options: DeriveChatRequestVaultModeOptions,
): VaultPersistenceMode {
  if (options.approvalId) {
    const fromApproval = originFromApprovalId(messages, options.approvalId);
    if (fromApproval) {
      return fromApproval.vaultMode;
    }
  }

  const fromMessages = originFromMessages(messages);
  if (fromMessages) {
    return fromMessages.vaultMode;
  }

  const fromPending = modeFromPendingMaps(
    options.pendingWriteApprovals ?? {},
    options.pendingLocalToolApprovals ?? {},
  );
  if (fromPending) {
    return fromPending;
  }

  const hasUnresolvedLocalWork = messages.some(
    (message) =>
      message.role === "assistant" &&
      message.parts.some(
        (part) => isToolUIPart(part) && isUnresolvedVaultToolPart(part),
      ),
  );
  if (hasUnresolvedLocalWork && options.uiVaultMode === "local") {
    return "local";
  }

  return options.uiVaultMode;
}