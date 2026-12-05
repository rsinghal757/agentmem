"use client";

import type { UIMessage } from "ai";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { shouldAutoSubmitAgentContinuation } from "./agent-chat-continuation";

/** Whether the chat should auto-submit after approvals or client tool outputs. */
export function shouldAutoSubmitLocalToolContinuation(
  requestVaultMode: VaultPersistenceMode,
  messages: UIMessage[],
): boolean {
  return shouldAutoSubmitAgentContinuation(requestVaultMode, messages);
}