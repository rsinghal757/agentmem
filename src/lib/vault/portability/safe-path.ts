import { normalizeVaultPath } from "@/lib/vault/paths";

export type SafeImportPathResult =
  | { ok: true; vaultPath: string }
  | { ok: false; reason: "empty" | "absolute" | "traversal" | "invalid" | "not_markdown" };

/**
 * Validate a ZIP or folder entry path before writing into the vault.
 * Rejects zip-slip (`..`), absolute paths, and non-markdown files.
 */
export function validateImportEntryPath(rawPath: string): SafeImportPathResult {
  const trimmed = rawPath.replace(/\\/g, "/").trim();
  if (!trimmed) {
    return { ok: false, reason: "empty" };
  }

  if (trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, reason: "absolute" };
  }

  const segments = trimmed.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "..")) {
    return { ok: false, reason: "traversal" };
  }

  if (segments.some((segment) => segment === ".")) {
    return { ok: false, reason: "invalid" };
  }

  const vaultPath = normalizeVaultPath(trimmed);
  if (!vaultPath.endsWith(".md")) {
    return { ok: false, reason: "not_markdown" };
  }

  const normalizedSegments = vaultPath.split("/");
  if (normalizedSegments.some((segment) => segment === "..")) {
    return { ok: false, reason: "traversal" };
  }

  return { ok: true, vaultPath };
}

const IGNORED_IMPORT_SEGMENTS = new Set([
  "__MACOSX",
  "Thumbs.db",
  ".DS_Store",
  ".git",
  ".obsidian",
  ".trash",
  ".agentmem",
]);

/** ZIP directory entries (trailing `/`) must not be normalized into `.md` notes. */
export function isZipDirectoryEntry(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/").trim();
  return normalized.endsWith("/");
}

/** True when an archive entry should be skipped (OS metadata, tool folders). */
export function shouldIgnoreImportArchiveEntry(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  return segments.some(
    (segment) => IGNORED_IMPORT_SEGMENTS.has(segment) || segment.startsWith("._"),
  );
}