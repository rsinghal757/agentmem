import type { UIMessage } from "ai";
import { isToolUIPart } from "ai";
import { buildPersistableHistoryMessage } from "@/lib/chat/history-mapping";

export type LocalToolOutputArgs =
  | {
      state?: "output-available";
      tool: string;
      toolCallId: string;
      output: unknown;
    }
  | {
      state: "output-error";
      tool: string;
      toolCallId: string;
      errorText: string;
    };

type AddToolOutput = (args: LocalToolOutputArgs) => void;

/**
 * Apply a completed local tool result onto in-memory UI messages for the
 * originating thread. Used when the user switched away before completion.
 */
export function applyToolOutputToMessages(
  messages: UIMessage[],
  args: LocalToolOutputArgs,
): UIMessage[] {
  return messages.map((message) => {
    if (message.role !== "assistant") {
      return message;
    }
    let changed = false;
    const parts = message.parts.map((part) => {
      if (!isToolUIPart(part) || part.toolCallId !== args.toolCallId) {
        return part;
      }
      changed = true;
      if (args.state === "output-error") {
        const { approval: _approval, output: _output, ...rest } = part as {
          approval?: unknown;
          output?: unknown;
        } & typeof part;
        return {
          ...rest,
          state: "output-error" as const,
          errorText: args.errorText,
        };
      }
      const { approval: _approval, errorText: _errorText, ...rest } = part as {
        approval?: unknown;
        errorText?: unknown;
      } & typeof part;
      return {
        ...rest,
        state: "output-available" as const,
        output: args.output,
      };
    });
    if (!changed) {
      return message;
    }
    return { ...message, parts } as UIMessage;
  });
}

/**
 * Deliver a completed local vault tool result.
 * - When `live`, forward to AI SDK `addToolOutput` (current thread).
 * - When stale (thread/vault switch), persist the terminal result onto the
 *   originating thread's stored chat messages so returning is not stuck pending.
 */
export async function deliverLocalToolOutput(options: {
  live: boolean;
  args: LocalToolOutputArgs;
  addToolOutput: AddToolOutput;
  stale?: {
    threadId: string;
    messages: UIMessage[];
    saveMessages: (
      threadId: string,
      messages: UIMessage[],
    ) => Promise<void>;
  };
}): Promise<void> {
  if (options.live) {
    options.addToolOutput(options.args);
    return;
  }
  const stale = options.stale;
  if (!stale) {
    return;
  }
  const updated = applyToolOutputToMessages(stale.messages, options.args);
  const touched = updated.some((message, index) => message !== stale.messages[index]);
  if (!touched) {
    return;
  }
  await stale.saveMessages(stale.threadId, updated);
}

/** Persist UI messages through the chat persistence shape AgentDock uses. */
export function uiMessagesToChatInputs(messages: UIMessage[]) {
  return messages.map((message) => buildPersistableHistoryMessage(message));
}
