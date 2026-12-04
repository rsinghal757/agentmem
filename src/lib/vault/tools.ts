import { tool } from "ai";
import type { VaultStorage } from "@/types/vault";
import { getPolicyVaultStorage } from "./storage";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultListInputSchema,
  vaultReadInputSchema,
  vaultSearchInputSchema,
  vaultWriteInputSchema,
} from "./vault-tool-schemas";
import {
  executeVaultDelete,
  executeVaultLink,
  executeVaultList,
  executeVaultRead,
  executeVaultSearch,
  executeVaultWrite,
} from "./vault-tool-executors";

export type VaultToolExecutionMode = "server" | "client";

export interface CreateVaultToolsOptions {
  storage?: VaultStorage;
  /** When `client`, tools are defined without server execute (browser runs them). */
  execution?: VaultToolExecutionMode;
  /** User preference for local/semantic vault search (hosted agent tools). */
  embeddingsEnabled?: boolean;
}

function clientVaultToolDefinitions() {
  return {
    vault_read: tool({
      description:
        "Read a vault note by path. Use before answering questions about topics that might already be documented.",
      inputSchema: vaultReadInputSchema,
    }),
    vault_write: tool({
      description:
        "Create or update a vault note. Use to persist knowledge, user preferences, decisions, or anything worth remembering long-term. Always include YAML frontmatter with title, tags, type, created, updated.",
      inputSchema: vaultWriteInputSchema,
    }),
    vault_search: tool({
      description:
        "Search the vault by keyword or semantic similarity. Use to check if a topic already exists before creating a new note.",
      inputSchema: vaultSearchInputSchema,
    }),
    vault_list: tool({
      description:
        "List vault files in a directory to understand the current structure.",
      inputSchema: vaultListInputSchema,
    }),
    vault_link: tool({
      description:
        "Add a wikilink from one note to another. Use to strengthen the knowledge graph.",
      inputSchema: vaultLinkInputSchema,
    }),
    vault_delete: tool({
      description: "Delete an outdated or incorrect note from the vault.",
      inputSchema: vaultDeleteInputSchema,
    }),
  };
}

function serverVaultTools(
  userId: string,
  storage: VaultStorage,
  embeddingsEnabled: boolean,
) {
  return {
    vault_read: tool({
      description:
        "Read a vault note by path. Use before answering questions about topics that might already be documented.",
      inputSchema: vaultReadInputSchema,
      execute: async ({ path }: { path: string }) =>
        executeVaultRead(userId, storage, path),
    }),

    vault_write: tool({
      description:
        "Create or update a vault note. Use to persist knowledge, user preferences, decisions, or anything worth remembering long-term. Always include YAML frontmatter with title, tags, type, created, updated.",
      inputSchema: vaultWriteInputSchema,
      execute: async (input: {
        path: string;
        content: string;
        reason: string;
      }) => {
        const result = await executeVaultWrite(userId, storage, input);
        if (result.success) {
          console.log("[Vault Tools] write", {
            userId,
            path: result.path,
          });
        } else {
          console.error("[Vault Tools] Write failed:", result.error);
        }
        return result;
      },
    }),

    vault_search: tool({
      description:
        "Search the vault by keyword or semantic similarity. Use to check if a topic already exists before creating a new note.",
      inputSchema: vaultSearchInputSchema,
      execute: async (input: {
        query: string;
        mode: "fulltext" | "semantic";
        limit: number;
      }) =>
        executeVaultSearch(userId, storage, input, {
          embeddingsEnabled,
        }),
    }),

    vault_list: tool({
      description:
        "List vault files in a directory to understand the current structure.",
      inputSchema: vaultListInputSchema,
      execute: async (input: { directory: string; recursive: boolean }) =>
        executeVaultList(userId, storage, input),
    }),

    vault_link: tool({
      description:
        "Add a wikilink from one note to another. Use to strengthen the knowledge graph.",
      inputSchema: vaultLinkInputSchema,
      execute: async (input: {
        fromPath: string;
        toPath: string;
        context: string;
      }) => executeVaultLink(userId, storage, input),
    }),

    vault_delete: tool({
      description: "Delete an outdated or incorrect note from the vault.",
      inputSchema: vaultDeleteInputSchema,
      execute: async (input: { path: string; reason: string }) =>
        executeVaultDelete(userId, storage, input),
    }),
  };
}

/**
 * Create all vault tools scoped to a specific user.
 * These tools are used by the ToolLoopAgent to manage the vault.
 */
export function createVaultTools(
  userId: string,
  options: CreateVaultToolsOptions = {},
) {
  if (options.execution === "client") {
    return clientVaultToolDefinitions();
  }
  const storage = options.storage ?? getPolicyVaultStorage(userId);
  return serverVaultTools(userId, storage, Boolean(options.embeddingsEnabled));
}
