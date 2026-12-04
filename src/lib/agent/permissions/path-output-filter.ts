import type {
  AgentContextDisclosure,
  AgentPermissionPolicy,
} from "@/types/agent-permissions";
import { isPathExcludedByPrefixes, isPathWithinReadScope } from "./path-scope";

export function isPathAllowedInAgentOutputs(
  path: string,
  policy: AgentPermissionPolicy,
  disclosure: AgentContextDisclosure,
): boolean {
  if (isPathExcludedByPrefixes(path, disclosure.excludedPathPrefixes)) {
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