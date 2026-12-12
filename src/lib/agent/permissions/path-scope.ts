import {
  canonicalizeVaultRelativePath,
  normalizeVaultPath,
} from "@/lib/vault/paths";
import type { AgentReadScope } from "@/types/agent-permissions";

/**
 * True when `path` matches an exclusion entry. Supports:
 * - exact note paths (`secrets/keys.md`)
 * - folder prefixes (`hr/` or `hr`)
 * - simple globs with `*` / `**` (for example `**` `/private/` `**`, `*.private.md`)
 */
export function isPathExcluded(
  path: string,
  exclusions: readonly string[],
): boolean {
  return isPathExcludedByPrefixes(path, [...exclusions]);
}

export function isPathExcludedByPrefixes(
  path: string,
  excludedPrefixes: string[],
): boolean {
  const normalized = normalizeVaultPath(path);
  const normalizedDir = canonicalizeVaultRelativePath(path).replace(/\/+$/, "");
  for (const rawPrefix of excludedPrefixes) {
    const separatorNormalized = rawPrefix
      .trim()
      .replace(/\\+/g, "/")
      .replace(/^\/+/, "");
    if (separatorNormalized.length === 0) {
      continue;
    }
    if (separatorNormalized.includes("*")) {
      if (
        matchSimpleGlob(normalized, separatorNormalized) ||
        matchSimpleGlob(normalizedDir, separatorNormalized)
      ) {
        return true;
      }
      continue;
    }
    const prefix = canonicalizeVaultRelativePath(separatorNormalized).replace(
      /\/+$/,
      "",
    );
    if (prefix.length === 0) {
      continue;
    }
    const withSlash = `${prefix}/`;
    if (
      normalized === prefix ||
      normalized === `${prefix}.md` ||
      normalizedDir === prefix
    ) {
      return true;
    }
    if (normalized.startsWith(withSlash) || normalizedDir.startsWith(withSlash)) {
      return true;
    }
  }
  return false;
}

function matchSimpleGlob(value: string, pattern: string): boolean {
  let index = 0;
  let regex = "^";
  while (index < pattern.length) {
    if (pattern.startsWith("**/", index)) {
      regex += "(?:.*/)?";
      index += 3;
      continue;
    }
    if (pattern.startsWith("**", index)) {
      regex += ".*";
      index += 2;
      continue;
    }
    if (pattern[index] === "*") {
      regex += "[^/]*";
      index += 1;
      continue;
    }
    const ch = pattern[index]!;
    regex += /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
    index += 1;
  }
  regex += "$";
  try {
    return new RegExp(regex).test(value);
  } catch {
    return false;
  }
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
  const trimmed = canonicalizeVaultRelativePath(folder).replace(/\/+$/, "");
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
    return canonicalizeVaultRelativePath(a).replace(/\/+$/, "");
  }
  if (na.startsWith(nb)) {
    return canonicalizeVaultRelativePath(a).replace(/\/+$/, "");
  }
  if (nb.startsWith(na)) {
    return canonicalizeVaultRelativePath(b).replace(/\/+$/, "");
  }
  return canonicalizeVaultRelativePath(a).replace(/\/+$/, "");
}

function pathMatchesFolder(normalizedPath: string, folder: string): boolean {
  const trimmed = canonicalizeVaultRelativePath(folder).replace(/\/+$/, "");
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
  const normalizedDir = canonicalizeVaultRelativePath(directory).replace(
    /\/+$/,
    "",
  );
  if (normalizedDir.length === 0 || normalizedDir === ".") {
    return true;
  }
  return readScope.folders.some((folder) => {
    const trimmed = canonicalizeVaultRelativePath(folder).replace(/\/+$/, "");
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