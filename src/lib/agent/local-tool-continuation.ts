"use client";

import {
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { isClientAgentStepBudgetExceeded } from "./agent-step-budget-client";

/** Whether the chat should auto-submit after client tool outputs (local mode only). */
export function shouldAutoSubmitLocalToolContinuation(
  requestVaultMode: VaultPersistenceMode,
  messages: UIMessage[],
): boolean {
  if (requestVaultMode !== "local") {
    return false;
  }
  if (isClientAgentStepBudgetExceeded(messages)) {
    return false;
  }
  return lastAssistantMessageIsCompleteWithToolCalls({ messages });
}