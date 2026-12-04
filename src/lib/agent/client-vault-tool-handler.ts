"use client";

import type { ChatOnToolCallCallback } from "ai";
import { executeVaultTool, isVaultToolName } from "./local-tools";
import { getClientVaultStorage } from "@/lib/vault/client/local-storage";
import { revalidateVaultCachesForPaths } from "@/lib/vault/client/revalidate-vault-swr";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import {
  isVaultToolMutation,
  vaultToolAffectedPaths,
} from "@/lib/vault/vault-tool-affected-paths";
import { readVaultRetrievalSettings } from "@/lib/vault/retrieval/settings";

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
  /** Vault mode for the in-flight chat request (not the live UI toggle). */
  getRequestVaultMode: () => VaultPersistenceMode | null;
}

function toolCallIsProviderExecuted(
  toolCall: { providerExecuted?: boolean },
): boolean {
  return toolCall.providerExecuted === true;
}

/** Runs vault tool calls against IndexedDB when the model streams client-side tools. */
export function createClientVaultToolOnToolCall({
  userId,
  vaultCacheKey,
  addToolOutput,
  getRequestVaultMode,
}: ClientVaultToolHandlerOptions): ChatOnToolCallCallback {
  return async ({ toolCall }) => {
    if (toolCall.dynamic) {
      return;
    }

    if (!isVaultToolName(toolCall.toolName)) {
      return;
    }

    if (getRequestVaultMode() !== "local") {
      return;
    }

    if (toolCallIsProviderExecuted(toolCall)) {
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
      const retrieval = readVaultRetrievalSettings();
      const output = await executeVaultTool(
        toolName,
        userId,
        storage,
        toolCall.input,
        { embeddingsEnabled: retrieval.localEmbeddingsEnabled },
      );

      if (isVaultToolMutation(toolName)) {
        const affectedPaths = vaultToolAffectedPaths(
          toolName,
          toolCall.input,
          output,
        );
        void revalidateVaultCachesForPaths(vaultCacheKey, affectedPaths);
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