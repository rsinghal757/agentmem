import { isToolUIPart, type UIMessage } from "ai";
import { isVaultToolName } from "@/lib/vault/vault-tool-names";

export type VaultToolCallTerminalState = "pending" | "terminal";

/** Whether a vault tool UI part has a single terminal output (success or error). */
export function vaultToolPartTerminalState(
  part: {
    state?: string;
    output?: unknown;
    errorText?: string;
  },
): VaultToolCallTerminalState {
  if (part.state === "output-available" || part.state === "output-error") {
    return "terminal";
  }
  if (part.output !== undefined || part.errorText !== undefined) {
    return "terminal";
  }
  return "pending";
}

export function enumerateVaultToolCalls(messages: UIMessage[]): {
  toolCallId: string;
  toolName: string;
  state: VaultToolCallTerminalState;
}[] {
  const calls: {
    toolCallId: string;
    toolName: string;
    state: VaultToolCallTerminalState;
  }[] = [];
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
      calls.push({
        toolCallId: part.toolCallId,
        toolName,
        state: vaultToolPartTerminalState(part),
      });
    }
  }
  return calls;
}

/** Every vault tool call in the transcript must end with exactly one terminal output. */
export function everyVaultToolCallHasTerminalOutput(messages: UIMessage[]): boolean {
  return enumerateVaultToolCalls(messages).every((call) => call.state === "terminal");
}