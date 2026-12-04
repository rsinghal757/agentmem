import { countWords } from "@/lib/vault/markdown";
import {
  vaultDeleteInputSchema,
  vaultLinkInputSchema,
  vaultListInputSchema,
  vaultReadInputSchema,
  vaultSearchInputSchema,
  vaultWriteInputSchema,
} from "@/lib/vault/vault-tool-schemas";
import type { VaultToolName } from "@/lib/vault/vault-tool-names";
import type { AgentPermissionPolicy } from "@/types/agent-permissions";
import {
  isPathWithinReadScope,
  listDirectoryWithinReadScope,
} from "./path-scope";

export type PermissionDecision =
  | { action: "allow" }
  | { action: "deny"; reason: string }
  | { action: "require_approval"; reason: string };

export function evaluateVaultToolPermission(
  toolName: VaultToolName,
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: {
    existingContent?: string | null;
    approved?: boolean;
  },
): PermissionDecision {
  if (options?.approved) {
    return allowUnlessScopeBlocks(toolName, rawInput, policy, {
      existingContent: options.existingContent,
    });
  }

  switch (toolName) {
    case "vault_read":
      return checkRead(rawInput, policy);
    case "vault_search":
      return checkSearch(rawInput, policy);
    case "vault_list":
      return checkList(rawInput, policy);
    case "vault_write":
      return checkWrite(rawInput, policy, options?.existingContent ?? null);
    case "vault_link":
      return checkLink(rawInput, policy);
    case "vault_delete":
      return checkDelete(rawInput, policy);
    default: {
      const _exhaustive: never = toolName;
      return { action: "deny", reason: `Unknown tool: ${_exhaustive}` };
    }
  }
}

function allowUnlessScopeBlocks(
  toolName: VaultToolName,
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  context?: { existingContent?: string | null },
): PermissionDecision {
  switch (toolName) {
    case "vault_write": {
      const decision = checkWrite(
        rawInput,
        policy,
        context?.existingContent ?? null,
      );
      if (decision.action === "require_approval") {
        return { action: "allow" };
      }
      return decision;
    }
    case "vault_delete":
    case "vault_link": {
      const decision = evaluateVaultToolPermission(toolName, rawInput, policy);
      if (decision.action === "require_approval") {
        return { action: "allow" };
      }
      return decision;
    }
    default:
      return evaluateVaultToolPermission(toolName, rawInput, policy);
  }
}

function checkRead(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  const { path } = vaultReadInputSchema.parse(rawInput);
  if (!isPathWithinReadScope(path, policy.readScope)) {
    return {
      action: "deny",
      reason: `Read blocked by scope policy for path: ${path}`,
    };
  }
  return { action: "allow" };
}

function checkSearch(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  if (policy.readScope.kind === "none") {
    return {
      action: "deny",
      reason: "Search blocked: agent read scope is disabled",
    };
  }
  vaultSearchInputSchema.parse(rawInput);
  if (policy.readScope.kind === "vault") {
    return { action: "allow" };
  }
  return {
    action: "allow",
  };
}

function checkList(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  const { directory } = vaultListInputSchema.parse(rawInput);
  if (!listDirectoryWithinReadScope(directory, policy.readScope)) {
    return {
      action: "deny",
      reason: `List blocked by read scope for directory: ${directory}`,
    };
  }
  return { action: "allow" };
}

function checkWrite(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  existingContent: string | null,
): PermissionDecision {
  const input = vaultWriteInputSchema.parse(rawInput);
  if (!isPathWithinReadScope(input.path, policy.readScope)) {
    return {
      action: "deny",
      reason: `Write blocked by read scope for path: ${input.path}`,
    };
  }

  const exists = existingContent !== null && existingContent !== undefined;
  if (!exists) {
    if (!policy.allowCreate) {
      return { action: "deny", reason: "Create notes is disabled for the agent" };
    }
    return { action: "allow" };
  }

  if (!policy.allowUpdate) {
    return { action: "deny", reason: "Updating notes is disabled for the agent" };
  }

  if (
    policy.requireApprovalForWriteOnExisting &&
    isSubstantialNote(existingContent, policy.substantialNoteWordThreshold)
  ) {
    return {
      action: "require_approval",
      reason: `Overwrite requires approval (${policy.substantialNoteWordThreshold}+ words)`,
    };
  }

  return { action: "allow" };
}

function checkLink(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  const input = vaultLinkInputSchema.parse(rawInput);
  if (!policy.allowLink) {
    return { action: "deny", reason: "Linking notes is disabled for the agent" };
  }
  if (
    !isPathWithinReadScope(input.fromPath, policy.readScope) ||
    !isPathWithinReadScope(input.toPath, policy.readScope)
  ) {
    return {
      action: "deny",
      reason: "Link blocked: path outside read scope",
    };
  }
  if (policy.requireApprovalForLink) {
    return {
      action: "require_approval",
      reason: "Link changes require approval",
    };
  }
  return { action: "allow" };
}

function checkDelete(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  const input = vaultDeleteInputSchema.parse(rawInput);
  if (!isPathWithinReadScope(input.path, policy.readScope)) {
    return {
      action: "deny",
      reason: `Delete blocked by read scope for path: ${input.path}`,
    };
  }
  if (!policy.allowDelete) {
    return {
      action: "deny",
      reason: "Delete is disabled for the agent (enable in agent permissions settings)",
    };
  }
  if (policy.requireApprovalForDelete) {
    return {
      action: "require_approval",
      reason: "Delete requires explicit approval",
    };
  }
  return { action: "allow" };
}

export function isSubstantialNote(
  content: string,
  threshold: number,
): boolean {
  return countWords(content) >= threshold;
}

export function vaultToolNeedsServerApproval(
  toolName: VaultToolName,
  input: unknown,
  policy: AgentPermissionPolicy,
  existingContent: string | null,
): boolean {
  const decision = evaluateVaultToolPermission(
    toolName,
    input,
    policy,
    { existingContent },
  );
  return decision.action === "require_approval";
}