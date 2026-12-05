import { isToolUIPart, type UIMessage } from "ai";
import type { AgentToolCallOrigin } from "./tool-call-origin";
import { parseToolCallOrigin, withToolCallOrigin } from "./tool-call-origin";

/** Embeds registered tool-call origins into persisted message parts. */
export function enrichMessagePartsWithToolOrigins(
  message: UIMessage,
  registry: ReadonlyMap<string, AgentToolCallOrigin>,
): UIMessage {
  const parts = message.parts.map((part) => {
    if (!isToolUIPart(part)) {
      return part;
    }
    const fromInput = parseToolCallOrigin(part.input);
    if (fromInput) {
      return part;
    }
    const origin = registry.get(part.toolCallId);
    if (!origin) {
      return part;
    }
    return {
      ...part,
      input: withToolCallOrigin(part.input, origin),
    };
  });
  return { ...message, parts };
}