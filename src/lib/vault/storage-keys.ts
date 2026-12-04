import { normalizeVaultPath } from "./paths";

/** Stable map/IndexedDB key for a user-scoped vault path. */
export function vaultStorageKey(userId: string, filePath: string): string {
  return `${userId}\0${normalizeVaultPath(filePath)}`;
}

/**
 * Filter absolute vault paths under {@link directory} for shallow or recursive listing.
 * Matches {@link DatabaseVaultStorage} / {@link InMemoryVaultStorage} semantics.
 */
export function filterVaultListedPaths(
  paths: string[],
  directory: string,
  recursive: boolean,
): string[] {
  const normalizedDirectory = directory ? normalizeVaultPath(directory) : "";
  const directoryPrefix = normalizedDirectory.replace(/\.md$/, "").replace(/\/$/, "");

  let filtered = paths.map((p) => normalizeVaultPath(p));

  if (directoryPrefix) {
    const dirPrefix = `${directoryPrefix}/`;
    filtered = filtered.filter((p) => p.startsWith(dirPrefix));
  }

  if (!recursive) {
    const dirSet = new Set<string>();
    filtered = filtered
      .map((p) => {
        const relative = directoryPrefix ? p.slice(directoryPrefix.length + 1) : p;
        const firstPart = relative.split("/")[0];
        return directoryPrefix ? `${directoryPrefix}/${firstPart}` : firstPart;
      })
      .filter((p) => {
        if (!dirSet.has(p)) {
          dirSet.add(p);
          return true;
        }
        return false;
      });
  }

  return filtered;
}