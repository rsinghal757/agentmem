import type { AgentContextDisclosure } from "@/types/agent-permissions";
import { isPathExcludedByPrefixes } from "./permissions/path-scope";

export function resolveCoreContextForAgent(
  disclosure: AgentContextDisclosure,
  coreFromVault: string,
): string {
  if (!disclosure.includeCoreMemory) {
    return "";
  }
  if (isPathExcludedByPrefixes("_core.md", disclosure.excludedPathPrefixes)) {
    return "";
  }
  return coreFromVault;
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