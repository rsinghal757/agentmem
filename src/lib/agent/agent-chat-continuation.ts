"use client";

import {
  lastAssistantMessageIsCompleteWithApprovalResponses,
  lastAssistantMessageIsCompleteWithToolCalls,
  type UIMessage,
} from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { isClientAgentStepBudgetExceeded } from "./agent-step-budget-client";

/**
 * Auto-continue after tool approvals (hosted + local) or after client tool outputs (local).
 */
export function shouldAutoSubmitAgentContinuation(
  requestVaultMode: VaultPersistenceMode,
  messages: UIMessage[],
): boolean {
  if (isClientAgentStepBudgetExceeded(messages)) {
    return false;
  }
  if (lastAssistantMessageIsCompleteWithApprovalResponses({ messages })) {
    return true;
  }
  if (
    requestVaultMode === "local" &&
    lastAssistantMessageIsCompleteWithToolCalls({ messages })
  ) {
    return true;
  }
  return false;
}