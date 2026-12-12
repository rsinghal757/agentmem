import { isToolUIPart, type UIMessage } from "ai";
import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import type { VaultStorage } from "@/types/vault";
import { evaluateVaultToolPermission } from "./permissions/check";
import { isVaultToolName, type VaultToolName } from "@/lib/vault/vault-tool-names";

export function toolCallHasApprovedApproval(
  messages: UIMessage[],
  toolCallId: string,
): boolean {
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part) || part.toolCallId !== toolCallId) {
        continue;
      }
      if (part.state === "approval-responded" && part.approval?.approved === true) {
        return true;
      }
      if (part.state === "output-available" && part.approval?.approved === true) {
        return true;
      }
    }
  }
  return false;
}

export function localToolAwaitingApproval(
  messages: UIMessage[],
  toolCallId: string,
): boolean {
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (
        isToolUIPart(part) &&
        part.toolCallId === toolCallId &&
        part.state === "approval-requested"
      ) {
        return true;
      }
    }
  }
  return false;
}

export async function shouldDeferLocalVaultToolExecution(options: {
  toolName: VaultToolName;
  toolCallId: string;
  input: unknown;
  messages: UIMessage[];
  policy: AgentPermissionPolicy;
  userId: string;
  storage: VaultStorage;
  disclosure?: AgentContextDisclosure;
}): Promise<{ defer: boolean; reason?: string }> {
  let existingContent: string | null = null;
  if (options.toolName === "vault_write") {
    const path = (options.input as { path?: string }).path;
    if (typeof path === "string") {
      existingContent = await options.storage.read(options.userId, path);
    }
  }

  const decision = evaluateVaultToolPermission(
    options.toolName,
    options.input,
    options.policy,
    {
      existingContent,
      approved: toolCallHasApprovedApproval(options.messages, options.toolCallId),
      disclosure: options.disclosure,
    },
  );

  if (decision.action === "deny") {
    return { defer: false, reason: decision.reason };
  }

  if (decision.action === "require_approval") {
    if (toolCallHasApprovedApproval(options.messages, options.toolCallId)) {
      return { defer: false };
    }
    if (localToolAwaitingApproval(options.messages, options.toolCallId)) {
      return { defer: true, reason: decision.reason };
    }
    return { defer: true, reason: decision.reason };
  }

  return { defer: false };
}

export type ApprovedVaultToolInvocation = {
  toolCallId: string;
  toolName: VaultToolName;
  input: unknown;
};

export function collectApprovedVaultToolsAwaitingOutput(
  messages: UIMessage[],
): ApprovedVaultToolInvocation[] {
  const pending: ApprovedVaultToolInvocation[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part)) {
        continue;
      }
      const toolName = part.type.replace(/^tool-/, "");
      if (!isVaultToolName(toolName)) {
        continue;
      }
      if (part.state !== "approval-responded") {
        continue;
      }
      if (part.approval?.approved !== true) {
        continue;
      }
      if (part.output !== undefined || part.errorText !== undefined) {
        continue;
      }
      pending.push({
        toolCallId: part.toolCallId,
        toolName,
        input: part.input,
      });
    }
  }
  return pending;
}

export type DeniedVaultToolInvocation = ApprovedVaultToolInvocation;

export function collectDeniedVaultToolsAwaitingOutput(
  messages: UIMessage[],
): DeniedVaultToolInvocation[] {
  const pending: DeniedVaultToolInvocation[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const part of message.parts) {
      if (!isToolUIPart(part)) {
        continue;
      }
      const toolName = part.type.replace(/^tool-/, "");
      if (!isVaultToolName(toolName)) {
        continue;
      }
      if (part.state !== "approval-responded") {
        continue;
      }
      if (part.approval?.approved !== false) {
        continue;
      }
      if (part.output !== undefined || part.errorText !== undefined) {
        continue;
      }
      pending.push({
        toolCallId: part.toolCallId,
        toolName,
        input: part.input,
      });
    }
  }
  return pending;
}