import { isToolUIPart, type UIMessage } from "ai";
import { trackNotePathUsage } from "./context-disclosure";
import { vaultToolAffectedPaths } from "@/lib/vault/vault-tool-affected-paths";
import { isVaultToolName } from "@/lib/vault/vault-tool-names";
import { findLastUserMessageIndex } from "./message-turn";

/** Collect vault note paths touched by completed tool parts since the latest user message. */
export function collectNotePathsUsedSinceLastUserMessage(
  messages: UIMessage[],
): string[] {
  const paths = new Set<string>();
  const startIndex = findLastUserMessageIndex(messages);
  const slice = startIndex >= 0 ? messages.slice(startIndex + 1) : messages;

  for (const message of slice) {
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
      if (part.state !== "output-available") {
        continue;
      }
      if (toolName === "vault_read") {
        const path = (part.input as { path?: string } | undefined)?.path;
        trackNotePathUsage(paths, path);
        continue;
      }
      if (toolName === "vault_search" && part.output) {
        const results = (part.output as { results?: { path: string }[] }).results ?? [];
        for (const result of results) {
          trackNotePathUsage(paths, result.path);
        }
        continue;
      }
      if (part.output) {
        for (const path of vaultToolAffectedPaths(toolName, part.input, part.output)) {
          trackNotePathUsage(paths, path);
        }
      }
    }
  }

  return [...paths];
}