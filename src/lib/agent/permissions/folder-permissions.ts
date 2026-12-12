import type {
  AgentFolderPermissionLevel,
  AgentFolderPermissionRule,
} from "@/types/agent-permissions";
import { canonicalizeVaultRelativePath } from "@/lib/vault/paths";
import { canonicalFolderPrefix } from "./path-scope";

const LEVEL_RANK: Record<AgentFolderPermissionLevel, number> = {
  "read-write": 0,
  "read-only": 1,
  ask: 2,
  deny: 3,
};

export function moreRestrictiveFolderPermissionLevel(
  a: AgentFolderPermissionLevel,
  b: AgentFolderPermissionLevel,
): AgentFolderPermissionLevel {
  return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

export function normalizeFolderPermissionPath(path: string): string {
  return canonicalizeVaultRelativePath(path).replace(/\/+$/, "");
}

/**
 * Resolve the effective folder permission for a vault path using
 * most-specific-prefix precedence. Returns null when no folder rule matches
 * (caller should fall back to global policy gates only).
 */
export function resolveFolderPermissionLevel(
  path: string,
  rules: readonly AgentFolderPermissionRule[],
): AgentFolderPermissionLevel | null {
  if (!rules || rules.length === 0) {
    return null;
  }

  const normalized = canonicalizeVaultRelativePath(path);
  let best: { level: AgentFolderPermissionLevel; specificity: number } | null =
    null;

  for (const rule of rules) {
    const folder = normalizeFolderPermissionPath(rule.path);
    if (folder.length === 0) {
      continue;
    }
    if (!pathMatchesFolderRule(normalized, folder)) {
      continue;
    }
    const specificity = canonicalFolderPrefix(folder).length;
    if (!best || specificity > best.specificity) {
      best = { level: rule.level, specificity };
    }
  }

  return best?.level ?? null;
}

function pathMatchesFolderRule(normalizedPath: string, folder: string): boolean {
  const prefix = `${folder}/`;
  return (
    normalizedPath === folder ||
    normalizedPath === `${folder}.md` ||
    normalizedPath.startsWith(prefix)
  );
}

export function isFolderLevelReadable(
  level: AgentFolderPermissionLevel | null,
): boolean {
  return level !== "deny";
}

export function isFolderLevelMutable(
  level: AgentFolderPermissionLevel | null,
): boolean {
  return level === null || level === "read-write" || level === "ask";
}

export function folderLevelRequiresApproval(
  level: AgentFolderPermissionLevel | null,
): boolean {
  return level === "ask";
}

/**
 * Merge authoritative + client folder rules. Clients may only tighten levels
 * and may not create a more-permissive child that escapes an authoritative
 * ancestor restriction.
 */
export function mergeFolderPermissionRules(
  authoritative: readonly AgentFolderPermissionRule[],
  proposed: readonly AgentFolderPermissionRule[],
): AgentFolderPermissionRule[] {
  const byKey = new Map<string, AgentFolderPermissionRule>();

  for (const rule of authoritative) {
    const path = normalizeFolderPermissionPath(rule.path);
    if (path.length === 0) continue;
    byKey.set(canonicalFolderPrefix(path), { path, level: rule.level });
  }

  for (const rule of proposed) {
    const path = normalizeFolderPermissionPath(rule.path);
    if (path.length === 0) continue;
    const key = canonicalFolderPrefix(path);
    const authResolved =
      resolveFolderPermissionLevel(`${path}/__probe__.md`, authoritative) ??
      "read-write";
    const clamped = moreRestrictiveFolderPermissionLevel(
      authResolved,
      rule.level,
    );
    const existing = byKey.get(key);
    if (existing) {
      byKey.set(key, {
        path,
        level: moreRestrictiveFolderPermissionLevel(existing.level, clamped),
      });
    } else {
      byKey.set(key, { path, level: clamped });
    }
  }

  return [...byKey.values()].sort((a, b) => a.path.localeCompare(b.path));
}
