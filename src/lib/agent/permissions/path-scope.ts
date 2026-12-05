import { normalizeVaultPath } from "@/lib/vault/paths";
import type { AgentReadScope } from "@/types/agent-permissions";

export function isPathExcludedByPrefixes(
  path: string,
  excludedPrefixes: string[],
): boolean {
  const normalized = normalizeVaultPath(path);
  for (const rawPrefix of excludedPrefixes) {
    const prefix = rawPrefix.trim().replace(/^\/+/, "");
    if (prefix.length === 0) {
      continue;
    }
    const withSlash = prefix.endsWith("/") ? prefix : `${prefix}/`;
    if (normalized === prefix || normalized === `${prefix}.md`) {
      return true;
    }
    if (normalized.startsWith(withSlash)) {
      return true;
    }
  }
  return false;
}

export function isPathWithinReadScope(
  path: string,
  readScope: AgentReadScope,
): boolean {
  const normalized = normalizeVaultPath(path);
  if (readScope.kind === "none") {
    return false;
  }
  if (readScope.kind === "vault") {
    return true;
  }
  return readScope.folders.some((folder) => pathMatchesFolder(normalized, folder));
}

/** Case-sensitive folder prefix (matches vault path rules). */
export function canonicalFolderPrefix(folder: string): string {
  const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return trimmed.length === 0 ? "" : `${trimmed}/`;
}

export function foldersHierarchicallyOverlap(a: string, b: string): boolean {
  const na = canonicalFolderPrefix(a);
  const nb = canonicalFolderPrefix(b);
  if (na.length === 0 || nb.length === 0) {
    return true;
  }
  return na === nb || na.startsWith(nb) || nb.startsWith(na);
}

export function moreSpecificFolderPath(a: string, b: string): string {
  const na = canonicalFolderPrefix(a);
  const nb = canonicalFolderPrefix(b);
  if (na === nb) {
    return a.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  }
  if (na.startsWith(nb)) {
    return a.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  }
  if (nb.startsWith(na)) {
    return b.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  }
  return a.trim().replace(/^\/+/, "").replace(/\/+$/, "");
}

function pathMatchesFolder(normalizedPath: string, folder: string): boolean {
  const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (trimmed.length === 0) {
    return true;
  }
  const prefix = `${trimmed}/`;
  return (
    normalizedPath === trimmed ||
    normalizedPath === `${trimmed}.md` ||
    normalizedPath.startsWith(prefix)
  );
}

export function listDirectoryWithinReadScope(
  directory: string,
  readScope: AgentReadScope,
): boolean {
  if (readScope.kind === "none") {
    return false;
  }
  if (readScope.kind === "vault") {
    return true;
  }
  const normalizedDir = directory.trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (normalizedDir.length === 0 || normalizedDir === ".") {
    return true;
  }
  return readScope.folders.some((folder) => {
    const trimmed = folder.trim().replace(/^\/+/, "").replace(/\/+$/, "");
    if (trimmed.length === 0) {
      return true;
    }
    return (
      normalizedDir === trimmed ||
      normalizedDir.startsWith(`${trimmed}/`) ||
      trimmed.startsWith(`${normalizedDir}/`)
    );
  });
}