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
import type {
  AgentContextDisclosure,
  AgentPermissionDenialCode,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import {
  folderLevelRequiresApproval,
  isFolderLevelMutable,
  isFolderLevelReadable,
  resolveFolderPermissionLevel,
} from "./folder-permissions";
import {
  isPathExcluded,
  isPathWithinReadScope,
  listDirectoryWithinReadScope,
} from "./path-scope";

export type PermissionDecision =
  | { action: "allow" }
  | {
      action: "deny";
      reason: string;
      denialCode: AgentPermissionDenialCode;
    }
  | {
      action: "require_approval";
      reason: string;
      denialCode: AgentPermissionDenialCode;
    };

export type EvaluateVaultToolPermissionOptions = {
  existingContent?: string | null;
  approved?: boolean;
  disclosure?: AgentContextDisclosure;
  excludedPathPrefixes?: readonly string[];
};

export function evaluateVaultToolPermission(
  toolName: VaultToolName,
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  if (options?.approved) {
    return allowUnlessScopeBlocks(toolName, rawInput, policy, {
      existingContent: options.existingContent,
      disclosure: options.disclosure,
      excludedPathPrefixes: options.excludedPathPrefixes,
    });
  }

  switch (toolName) {
    case "vault_read":
      return checkRead(rawInput, policy, options);
    case "vault_search":
      return checkSearch(rawInput, policy);
    case "vault_list":
      return checkList(rawInput, policy, options);
    case "vault_write":
      return checkWrite(rawInput, policy, options?.existingContent ?? null, options);
    case "vault_link":
      return checkLink(rawInput, policy, options);
    case "vault_delete":
      return checkDelete(rawInput, policy, options);
    default: {
      const _exhaustive: never = toolName;
      return {
        action: "deny",
        reason: `Unknown tool: ${_exhaustive}`,
        denialCode: "UNKNOWN",
      };
    }
  }
}

function exclusionsFromOptions(
  options?: EvaluateVaultToolPermissionOptions,
): readonly string[] {
  if (options?.excludedPathPrefixes) {
    return options.excludedPathPrefixes;
  }
  return options?.disclosure?.excludedPathPrefixes ?? [];
}

function denyExcluded(path: string): PermissionDecision {
  return {
    action: "deny",
    reason: `Path excluded from agent access: ${path}`,
    denialCode: "PATH_EXCLUDED",
  };
}

function denyFolder(path: string): PermissionDecision {
  return {
    action: "deny",
    reason: `Folder permission denies agent access for path: ${path}`,
    denialCode: "FOLDER_DENIED",
  };
}

function denyReadOnly(path: string): PermissionDecision {
  return {
    action: "deny",
    reason: `Folder is read-only for the agent: ${path}`,
    denialCode: "FOLDER_READ_ONLY",
  };
}

function allowUnlessScopeBlocks(
  toolName: VaultToolName,
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  context?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  switch (toolName) {
    case "vault_write": {
      const decision = checkWrite(
        rawInput,
        policy,
        context?.existingContent ?? null,
        context,
      );
      if (decision.action === "require_approval") {
        return { action: "allow" };
      }
      return decision;
    }
    case "vault_delete":
    case "vault_link": {
      const decision = evaluateVaultToolPermission(toolName, rawInput, policy, {
        disclosure: context?.disclosure,
        excludedPathPrefixes: context?.excludedPathPrefixes,
      });
      if (decision.action === "require_approval") {
        return { action: "allow" };
      }
      return decision;
    }
    default:
      return evaluateVaultToolPermission(toolName, rawInput, policy, context);
  }
}

function checkPathReadable(
  path: string,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision | null {
  if (isPathExcluded(path, exclusionsFromOptions(options))) {
    return denyExcluded(path);
  }
  if (!isPathWithinReadScope(path, policy.readScope)) {
    return {
      action: "deny",
      reason: `Read blocked by scope policy for path: ${path}`,
      denialCode: "OUT_OF_SCOPE",
    };
  }
  const folderLevel = resolveFolderPermissionLevel(
    path,
    policy.folderPermissions ?? [],
  );
  if (!isFolderLevelReadable(folderLevel)) {
    return denyFolder(path);
  }
  return null;
}

/** Hard denials for mutations (exclusions, deny/read-only folders, scope). */
function checkPathMutationHardDeny(
  path: string,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision | null {
  const readable = checkPathReadable(path, policy, options);
  if (readable) {
    return readable;
  }
  const folderLevel = resolveFolderPermissionLevel(
    path,
    policy.folderPermissions ?? [],
  );
  if (!isFolderLevelMutable(folderLevel)) {
    return denyReadOnly(path);
  }
  return null;
}

function folderAskDecision(
  path: string,
  policy: AgentPermissionPolicy,
): PermissionDecision | null {
  const folderLevel = resolveFolderPermissionLevel(
    path,
    policy.folderPermissions ?? [],
  );
  if (folderLevelRequiresApproval(folderLevel)) {
    return {
      action: "require_approval",
      reason: `Folder requires approval before agent mutations: ${path}`,
      denialCode: "FOLDER_ASK",
    };
  }
  return null;
}

function checkRead(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  const { path } = vaultReadInputSchema.parse(rawInput);
  return checkPathReadable(path, policy, options) ?? { action: "allow" };
}

function checkSearch(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
): PermissionDecision {
  if (policy.readScope.kind === "none") {
    return {
      action: "deny",
      reason: "Search blocked: agent read scope is disabled",
      denialCode: "OUT_OF_SCOPE",
    };
  }
  vaultSearchInputSchema.parse(rawInput);
  return { action: "allow" };
}

function checkList(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  const { directory } = vaultListInputSchema.parse(rawInput);
  if (isPathExcluded(directory || ".", exclusionsFromOptions(options))) {
    return denyExcluded(directory || "/");
  }
  const folderLevel = resolveFolderPermissionLevel(
    directory.length === 0 ? "." : directory,
    policy.folderPermissions ?? [],
  );
  if (directory.length > 0 && !isFolderLevelReadable(folderLevel)) {
    return denyFolder(directory);
  }
  if (!listDirectoryWithinReadScope(directory, policy.readScope)) {
    return {
      action: "deny",
      reason: `List blocked by read scope for directory: ${directory}`,
      denialCode: "OUT_OF_SCOPE",
    };
  }
  return { action: "allow" };
}

function checkWrite(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  existingContent: string | null,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  const input = vaultWriteInputSchema.parse(rawInput);
  const hardDeny = checkPathMutationHardDeny(input.path, policy, options);
  if (hardDeny) {
    return hardDeny;
  }

  const exists = existingContent !== null && existingContent !== undefined;
  if (!exists) {
    if (!policy.allowCreate) {
      return {
        action: "deny",
        reason: "Create notes is disabled for the agent",
        denialCode: "CAPABILITY_DISABLED",
      };
    }
  } else if (!policy.allowUpdate) {
    return {
      action: "deny",
      reason: "Updating notes is disabled for the agent",
      denialCode: "CAPABILITY_DISABLED",
    };
  }

  const folderAsk = folderAskDecision(input.path, policy);
  if (folderAsk) {
    return folderAsk;
  }

  if (
    exists &&
    policy.requireApprovalForWriteOnExisting &&
    isSubstantialNote(existingContent, policy.substantialNoteWordThreshold)
  ) {
    return {
      action: "require_approval",
      reason: `Overwrite requires approval (${policy.substantialNoteWordThreshold}+ words)`,
      denialCode: "APPROVAL_REQUIRED",
    };
  }

  return { action: "allow" };
}

function checkLink(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  const input = vaultLinkInputSchema.parse(rawInput);
  if (!policy.allowLink) {
    return {
      action: "deny",
      reason: "Linking notes is disabled for the agent",
      denialCode: "CAPABILITY_DISABLED",
    };
  }
  for (const path of [input.fromPath, input.toPath]) {
    const hardDeny = checkPathMutationHardDeny(path, policy, options);
    if (hardDeny) {
      return hardDeny;
    }
  }
  for (const path of [input.fromPath, input.toPath]) {
    const folderAsk = folderAskDecision(path, policy);
    if (folderAsk) {
      return folderAsk;
    }
  }
  if (policy.requireApprovalForLink) {
    return {
      action: "require_approval",
      reason: "Link changes require approval",
      denialCode: "APPROVAL_REQUIRED",
    };
  }
  return { action: "allow" };
}

function checkDelete(
  rawInput: unknown,
  policy: AgentPermissionPolicy,
  options?: EvaluateVaultToolPermissionOptions,
): PermissionDecision {
  const input = vaultDeleteInputSchema.parse(rawInput);
  const hardDeny = checkPathMutationHardDeny(input.path, policy, options);
  if (hardDeny) {
    return hardDeny;
  }
  if (!policy.allowDelete) {
    return {
      action: "deny",
      reason:
        "Delete is disabled for the agent (enable in agent permissions settings)",
      denialCode: "CAPABILITY_DISABLED",
    };
  }
  const folderAsk = folderAskDecision(input.path, policy);
  if (folderAsk) {
    return folderAsk;
  }
  if (policy.requireApprovalForDelete) {
    return {
      action: "require_approval",
      reason: "Delete requires explicit approval",
      denialCode: "APPROVAL_REQUIRED",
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
  disclosure?: AgentContextDisclosure,
): boolean {
  const decision = evaluateVaultToolPermission(toolName, input, policy, {
    existingContent,
    disclosure,
  });
  return decision.action === "require_approval";
}
