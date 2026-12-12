import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import { normalizeVaultPath } from "@/lib/vault/paths";
import type { AgentReadScope } from "@/types/agent-permissions";
import {
  isFolderLevelReadable,
  resolveFolderPermissionLevel,
} from "./folder-permissions";
import { isPathExcludedByPrefixes, isPathWithinReadScope } from "./path-scope";

/** Directory paths in list output are not markdown file paths (no `.md` suffix). */
export function normalizeListEntryPath(path: string): string {
  const trimmed = path.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (trimmed.length === 0) {
    return "";
  }
  return trimmed
    .split("/")
    .filter((segment) => segment.length > 0)
    .join("/");
}

function isDirectoryListEntry(path: string): boolean {
  return !normalizeListEntryPath(path).endsWith(".md");
}

function isDirectoryWithinReadScope(
  directoryPath: string,
  readScope: AgentReadScope,
): boolean {
  if (readScope.kind === "none") {
    return false;
  }
  if (readScope.kind === "vault") {
    return true;
  }
  const normalizedDir = normalizeListEntryPath(directoryPath);
  if (normalizedDir.length === 0) {
    return true;
  }
  return readScope.folders.some((folder) => {
    const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (trimmed.length === 0) {
      return true;
    }
    return (
      normalizedDir === trimmed ||
      trimmed.startsWith(`${normalizedDir}/`) ||
      normalizedDir.startsWith(`${trimmed}/`)
    );
  });
}

export function isPathAllowedInAgentOutputs(
  path: string,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
): boolean {
  if (isPathExcludedByPrefixes(path, disclosure.excludedPathPrefixes)) {
    return false;
  }
  const folderLevel = resolveFolderPermissionLevel(
    path,
    policy.folderPermissions ?? [],
  );
  if (!isFolderLevelReadable(folderLevel)) {
    return false;
  }
  return isPathWithinReadScope(path, policy.readScope);
}

export function filterPathsForAgentOutputs(
  paths: string[],
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
): string[] {
  return paths.filter((path) =>
    isPathAllowedInAgentOutputs(path, policy, disclosure),
  );
}

/** List entry is a strict ancestor directory of at least one scoped folder (navigation only). */
export function isStrictAncestorOfScopedFolder(
  entryPath: string,
  readScope: AgentReadScope,
): boolean {
  if (readScope.kind !== "folders") {
    return false;
  }
  const entry = normalizeListEntryPath(entryPath);
  if (entry.length === 0) {
    return false;
  }
  const entryPrefix = `${entry}/`;
  return readScope.folders.some((folder) => {
    const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (trimmed.length === 0) {
      return false;
    }
    return trimmed.startsWith(entryPrefix) && trimmed !== entry;
  });
}

/**
 * List output may include ancestor directories toward scoped folders, but never
 * sibling branches or out-of-scope notes.
 */
export function isListPathAllowedInAgentOutputs(
  path: string,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
): boolean {
  if (isPathExcludedByPrefixes(path, disclosure.excludedPathPrefixes)) {
    return false;
  }
  const folderLevel = resolveFolderPermissionLevel(
    path,
    policy.folderPermissions ?? [],
  );
  if (!isFolderLevelReadable(folderLevel)) {
    return false;
  }
  if (isDirectoryListEntry(path)) {
    if (isDirectoryWithinReadScope(path, policy.readScope)) {
      return true;
    }
    if (isStrictAncestorOfScopedFolder(path, policy.readScope)) {
      return true;
    }
    return false;
  }
  return isPathWithinReadScope(normalizeVaultPath(path), policy.readScope);
}

export function filterListPathsForAgentOutputs(
  paths: string[],
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
): string[] {
  return paths.filter((path) =>
    isListPathAllowedInAgentOutputs(path, policy, disclosure),
  );
}