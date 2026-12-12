import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import {
  isFolderLevelReadable,
  resolveFolderPermissionLevel,
} from "./permissions/folder-permissions";
import { isPathExcludedByPrefixes, isPathWithinReadScope } from "./permissions/path-scope";

const CORE_VAULT_PATH = "_core.md";

export type CoreContextResolution = {
  text: string;
  suppressedByPolicy: boolean;
};

export function resolveCoreContextForAgent(
  disclosure: AgentContextDisclosure,
  coreFromVault: string,
  policy?: AgentPermissionPolicy,
): CoreContextResolution {
  if (!disclosure.includeCoreMemory) {
    return { text: "", suppressedByPolicy: true };
  }
  if (isPathExcludedByPrefixes(CORE_VAULT_PATH, disclosure.excludedPathPrefixes)) {
    return { text: "", suppressedByPolicy: true };
  }
  if (policy) {
    if (policy.readScope.kind === "none") {
      return { text: "", suppressedByPolicy: true };
    }
    if (!isPathWithinReadScope(CORE_VAULT_PATH, policy.readScope)) {
      return { text: "", suppressedByPolicy: true };
    }
    const folderLevel = resolveFolderPermissionLevel(
      CORE_VAULT_PATH,
      policy.folderPermissions ?? [],
    );
    if (!isFolderLevelReadable(folderLevel)) {
      return { text: "", suppressedByPolicy: true };
    }
  }
  return { text: coreFromVault, suppressedByPolicy: false };
}

/** @deprecated Use {@link resolveCoreContextForAgent} and `.text` for new code. */
export function resolveCoreContextText(
  disclosure: AgentContextDisclosure,
  coreFromVault: string,
  policy?: AgentPermissionPolicy,
): string {
  return resolveCoreContextForAgent(disclosure, coreFromVault, policy).text;
}

export function filterSearchResultsForDisclosure<T extends { path: string }>(
  results: T[],
  disclosure: AgentContextDisclosure,
): T[] {
  return results.filter(
    (result) =>
      !isPathExcludedByPrefixes(result.path, disclosure.excludedPathPrefixes),
  );
}

export function trackNotePathUsage(
  usedPaths: Set<string>,
  path: string | undefined | null,
): void {
  if (!path || path.trim().length === 0) {
    return;
  }
  usedPaths.add(path.trim());
}