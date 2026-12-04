import type { VaultStorage } from "@/types/vault";

/** Sibling path for a hosted copy when local content differs (Obsidian-style). */
export function hostedCopyConflictPath(notePath: string): string {
  if (!notePath.endsWith(".md")) {
    return `${notePath} (hosted copy)`;
  }
  const base = notePath.slice(0, -".md".length);
  return `${base} (hosted copy).md`;
}

/** `foo (hosted copy 2).md` when the first conflict sibling is taken. */
export function hostedCopyConflictPathWithIndex(notePath: string, index: number): string {
  if (index <= 1) {
    return hostedCopyConflictPath(notePath);
  }
  if (!notePath.endsWith(".md")) {
    return `${notePath} (hosted copy ${index})`;
  }
  const base = notePath.slice(0, -".md".length);
  return `${base} (hosted copy ${index}).md`;
}

/**
 * Pick a path for the hosted duplicate that does not clobber unlike local content.
 * Reuses an existing path only when its body already matches {@link hostedContent}.
 */
export async function resolveHostedCopyDestination(
  storage: VaultStorage,
  userId: string,
  originalPath: string,
  hostedContent: string,
): Promise<string | null> {
  for (let index = 1; index < 50; index += 1) {
    const candidate = hostedCopyConflictPathWithIndex(originalPath, index);
    const existing = await storage.read(userId, candidate);
    if (existing === null) {
      return candidate;
    }
    if (existing === hostedContent) {
      return null;
    }
  }
  return hostedCopyConflictPathWithIndex(originalPath, 50);
}