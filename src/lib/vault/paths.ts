/**
 * Shared vault-relative path canonicalization.
 *
 * Used by vault I/O, folder-permission rules, exclusions, and read-scope checks
 * so backslash / `..` / `.` tricks cannot bypass deny rules.
 */

/**
 * Canonicalize a vault-relative path without forcing a `.md` suffix:
 * - trim whitespace
 * - strip leading `/` or `\`
 * - convert `\` → `/`
 * - collapse duplicate `/`
 * - drop `.` segments
 * - resolve `..` (escape above vault root collapses to empty / remaining suffix)
 */
export function canonicalizeVaultRelativePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  const noLeading = trimmed.replace(/^[/\\]+/, "");
  const normalizedSeparators = noLeading.replace(/\\+/g, "/");
  const collapsed = normalizedSeparators.replace(/\/+/g, "/");
  const segments = collapsed.split("/");
  const out: string[] = [];

  for (const segment of segments) {
    if (segment.length === 0 || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (out.length > 0) {
        out.pop();
      }
      continue;
    }
    out.push(segment);
  }

  return out.join("/");
}

/**
 * Normalize vault paths so all systems resolve to the same canonical markdown file path.
 */
export function normalizeVaultPath(inputPath: string): string {
  const cleaned = canonicalizeVaultRelativePath(inputPath);

  if (!cleaned) {
    return "untitled.md";
  }

  if (cleaned.endsWith(".md")) {
    return cleaned;
  }

  const filename = cleaned.split("/").pop() || "";
  if (filename.includes(".")) {
    return cleaned;
  }

  return `${cleaned}.md`;
}
