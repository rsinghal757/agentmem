"use client";

import type { ChatOnToolCallCallback } from "ai";
import { executeVaultTool, isVaultToolName, vaultToolMutatesStorage } from "./local-tools";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { revalidateVaultListCaches } from "@/lib/vault/client/revalidate-vault-swr";

type AddToolOutput = {
  (options: {
    state?: "output-available";
    tool: string;
    toolCallId: string;
    output: unknown;
    errorText?: never;
  }): void;
  (options: {
    state: "output-error";
    tool: string;
    toolCallId: string;
    output?: never;
    errorText: string;
  }): void;
};

export interface ClientVaultToolHandlerOptions {
  userId: string | null;
  vaultCacheKey: string;
  addToolOutput: AddToolOutput;
}

/** Runs vault tool calls against IndexedDB when the model streams client-side tools. */
export function createClientVaultToolOnToolCall({
  userId,
  vaultCacheKey,
  addToolOutput,
}: ClientVaultToolHandlerOptions): ChatOnToolCallCallback {
  return async ({ toolCall }) => {
    if (toolCall.dynamic) {
      return;
    }

    if (!isVaultToolName(toolCall.toolName)) {
      return;
    }

    const toolName = toolCall.toolName;

    if (!userId) {
      addToolOutput({
        state: "output-error",
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        errorText: "Sign in required to run vault tools locally",
      });
      return;
    }

    try {
      const storage = getClientVaultStorage();
      const output = await executeVaultTool(
        toolName,
        userId,
        storage,
        toolCall.input,
      );

      if (vaultToolMutatesStorage(toolName)) {
        void revalidateVaultListCaches(vaultCacheKey);
      }

      addToolOutput({
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        output,
      });
    } catch (error) {
      addToolOutput({
        state: "output-error",
        tool: toolName,
        toolCallId: toolCall.toolCallId,
        errorText:
          error instanceof Error ? error.message : "Local vault tool failed",
      });
    }
  };
}