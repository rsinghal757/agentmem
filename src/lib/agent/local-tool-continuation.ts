import {
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { isAgentStepBudgetExceeded } from "./agent-step-budget";

/** Whether the chat should auto-submit after client tool outputs (local mode only). */
export function shouldAutoSubmitLocalToolContinuation(
  requestVaultMode: VaultPersistenceMode,
  messages: UIMessage[],
): boolean {
  if (requestVaultMode !== "local") {
    return false;
  }
  if (isAgentStepBudgetExceeded(messages)) {
    return false;
  }
  return lastAssistantMessageIsCompleteWithToolCalls({ messages });
}