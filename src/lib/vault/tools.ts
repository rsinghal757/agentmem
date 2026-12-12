import { tool } from "ai";
import type { VaultStorage } from "@/types/vault";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import { getPolicyVaultStorage } from "./storage";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultListInputSchema,
  vaultReadInputSchema,
  vaultSearchInputSchema,
  vaultWriteInputSchema,
} from "./vault-tool-schemas";
import { vaultToolNeedsServerApproval } from "@/lib/agent/permissions/check";
import {
  AgentPermissionDeniedError,
  runVaultToolWithPermissions,
} from "@/lib/agent/permission-aware-vault-tools";
import { DEFAULT_AGENT_PERMISSION_POLICY } from "@/lib/agent/permissions/defaults";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "@/lib/agent/permissions/defaults";
import type { AgentContextDisclosure } from "@/types/agent-permissions";

export type VaultToolExecutionMode = "server" | "client";

export interface CreateVaultToolsOptions {
  storage?: VaultStorage;
  /** When `client`, tools are defined without server execute (browser runs them). */
  execution?: VaultToolExecutionMode;
  permissionPolicy?: AgentPermissionPolicy;
  contextDisclosure?: AgentContextDisclosure;
  /** User preference for local/semantic vault search (hosted agent tools). */
  embeddingsEnabled?: boolean;
}

function needsApprovalFactory(
  toolName: "vault_write" | "vault_delete" | "vault_link",
  userId: string,
  storage: VaultStorage,
  policy: AgentPermissionPolicy,
) {
  return async (input: unknown) => {
    let existing: string | null = null;
    if (toolName === "vault_write") {
      const parsed = vaultWriteInputSchema.safeParse(input);
      if (parsed.success) {
        existing = await storage.read(userId, parsed.data.path);
      }
    }
    return vaultToolNeedsServerApproval(toolName, input, policy, existing);
  };
}

function clientVaultToolDefinitions(policy: AgentPermissionPolicy) {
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
      needsApproval: policy.requireApprovalForLink,
    }),
    vault_delete: tool({
      description: "Delete an outdated or incorrect note from the vault.",
      inputSchema: vaultDeleteInputSchema,
      needsApproval: policy.requireApprovalForDelete,
    }),
  };
}

function serverVaultTools(
  userId: string,
  storage: VaultStorage,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
  embeddingsEnabled: boolean,
) {
  const run = async (
    toolName: Parameters<typeof runVaultToolWithPermissions>[0]["toolName"],
    input: unknown,
    approved?: boolean,
  ) =>
    runVaultToolWithPermissions({
      toolName,
      userId,
      storage,
      input,
      policy,
      disclosure,
      approved,
      embeddingsEnabled,
    });

  return {
    vault_read: tool({
      description:
        "Read a vault note by path. Use before answering questions about topics that might already be documented.",
      inputSchema: vaultReadInputSchema,
      execute: async ({ path }: { path: string }) => {
        try {
          return await run("vault_read", { path });
        } catch (error) {
          return permissionErrorResult(error);
        }
      },
    }),

    vault_write: tool({
      description:
        "Create or update a vault note. Use to persist knowledge, user preferences, decisions, or anything worth remembering long-term. Always include YAML frontmatter with title, tags, type, created, updated.",
      inputSchema: vaultWriteInputSchema,
      needsApproval: needsApprovalFactory("vault_write", userId, storage, policy),
      execute: async (input: {
        path: string;
        content: string;
        reason: string;
      }) => {
        try {
          const result = await run("vault_write", input, true);
          if (
            result &&
            typeof result === "object" &&
            "success" in result &&
            result.success
          ) {
            console.log("[Vault Tools] write", { userId, path: input.path });
          }
          return result;
        } catch (error) {
          return permissionErrorResult(error);
        }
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
      }) => {
        try {
          return await run("vault_search", input);
        } catch (error) {
          return permissionErrorResult(error);
        }
      },
    }),

    vault_list: tool({
      description:
        "List vault files in a directory to understand the current structure.",
      inputSchema: vaultListInputSchema,
      execute: async (input: { directory: string; recursive: boolean }) => {
        try {
          return await run("vault_list", input);
        } catch (error) {
          return permissionErrorResult(error);
        }
      },
    }),

    vault_link: tool({
      description:
        "Add a wikilink from one note to another. Use to strengthen the knowledge graph.",
      inputSchema: vaultLinkInputSchema,
      needsApproval: needsApprovalFactory("vault_link", userId, storage, policy),
      execute: async (input: {
        fromPath: string;
        toPath: string;
        context: string;
      }) => {
        try {
          return await run("vault_link", input, true);
        } catch (error) {
          return permissionErrorResult(error);
        }
      },
    }),

    vault_delete: tool({
      description: "Delete an outdated or incorrect note from the vault.",
      inputSchema: vaultDeleteInputSchema,
      needsApproval: needsApprovalFactory("vault_delete", userId, storage, policy),
      execute: async (input: { path: string; reason: string }) => {
        try {
          return await run("vault_delete", input, true);
        } catch (error) {
          return permissionErrorResult(error);
        }
      },
    }),
  };
}

function permissionErrorResult(error: unknown): {
  success: false;
  error: string;
  code?: string;
  denialCode?: string;
} {
  if (error instanceof AgentPermissionDeniedError) {
    return {
      success: false,
      error: error.message,
      code: error.code,
      denialCode: error.denialCode,
    };
  }
  return {
    success: false,
    error: error instanceof Error ? error.message : "Vault tool failed",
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
  const policy = options.permissionPolicy ?? DEFAULT_AGENT_PERMISSION_POLICY;
  const disclosure =
    options.contextDisclosure ?? DEFAULT_AGENT_CONTEXT_DISCLOSURE;

  if (options.execution === "client") {
    return clientVaultToolDefinitions(policy);
  }
  const storage = options.storage ?? getPolicyVaultStorage(userId);
  return serverVaultTools(
    userId,
    storage,
    policy,
    disclosure,
    Boolean(options.embeddingsEnabled),
  );
}
