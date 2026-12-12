const DEFAULT_VAULT_ROUTE_PREFIX = "/vault";

/** Build a vault route path with per-segment URL encoding. */
export function buildVaultHref(
  path: string,
  options?: { routePrefix?: string },
): string {
  const prefix = options?.routePrefix ?? DEFAULT_VAULT_ROUTE_PREFIX;
  const encodedPath = path
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  return `${prefix}/${encodedPath}`;
}

export function buildOfflineVaultHref(path: string): string {
  const params = new URLSearchParams({ note: path });
  return `/offline?${params.toString()}`;
}

export function buildOfflineGraphHref(options?: { focus?: string }): string {
  const params = new URLSearchParams({ view: "graph" });
  if (options?.focus) {
    params.set("focus", options.focus);
  }
  return `/offline?${params.toString()}`;
}

export function activeVaultPathFromPathname(pathname: string): string | undefined {
  if (pathname.startsWith("/vault/")) {
    return decodeURIComponent(pathname.slice("/vault/".length));
  }
  return undefined;
}

export function activeVaultPathFromOfflineSearch(
  searchParams: Pick<URLSearchParams, "get">,
): string | undefined {
  const raw = searchParams.get("note");
  if (!raw) {
    return undefined;
  }
  return raw;
}

/**
 * Resolve a wikilink reference to a concrete markdown path from known vault files.
 *
 * Supports full paths (with or without .md) and filename-only links like [[chiara-marletto]].
 */
export function resolveVaultLinkTarget(
  linkName: string,
  allPaths: string[],
): string | null {
  const normalizedLink = linkName.trim();
  if (!normalizedLink) return null;

  if (allPaths.includes(normalizedLink)) {
    return normalizedLink;
  }

  const withExtension = normalizedLink.endsWith(".md")
    ? normalizedLink
    : `${normalizedLink}.md`;
  if (allPaths.includes(withExtension)) {
    return withExtension;
  }

  for (const path of allPaths) {
    const filename = path.split("/").pop()?.replace(/\.md$/, "");
    if (filename === normalizedLink) {
      return path;
    }
  }

  return null;
}

export type VaultNoteHrefBuilder = (path: string) => string;

/** Rewrite `[[wikilinks]]` into markdown links pointing at vault routes. */
export function markdownWithWikiLinks(
  content: string,
  allPaths: string[] = [],
  hrefForNote: VaultNoteHrefBuilder = buildVaultHref,
) {
  return content.replace(/\[\[([^\]]+)\]\]/g, (_, raw) => {
    const [target, display] = String(raw).split("|");
    const trimmedTarget = target.trim();
    const text = (display || target).trim();
    const resolvedPath = resolveVaultLinkTarget(trimmedTarget, allPaths) || trimmedTarget;
    return `[${text}](${hrefForNote(resolvedPath)})`;
  });
}
