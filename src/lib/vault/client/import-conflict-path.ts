import type { VaultStorage } from "@/types/vault";

function randomConflictSuffix(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  }
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 8);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.slice(0, 8);
}

const NUMBERED_HOSTED_COPY_SLOTS = 50;
const HASH_SUFFIX_ATTEMPTS = 32;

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

/** Unique sibling when numbered slots are exhausted, e.g. `note (hosted copy a1b2c3d4).md`. */
export function hostedCopyConflictPathWithHashSuffix(
  notePath: string,
  suffix: string,
): string {
  if (!notePath.endsWith(".md")) {
    return `${notePath} (hosted copy ${suffix})`;
  }
  const base = notePath.slice(0, -".md".length);
  return `${base} (hosted copy ${suffix}).md`;
}

/** Last-resort sibling path when numbered/hash slots are exhausted. */
export function guaranteedUniqueConflictCopyPath(
  notePath: string,
  suffix = randomConflictSuffix(),
): string {
  if (!notePath.endsWith(".md")) {
    return `${notePath} (conflict ${suffix})`;
  }
  const base = notePath.slice(0, -".md".length);
  return `${base} (conflict ${suffix}).md`;
}

export async function shortContentHash(content: string): Promise<string> {
  const data = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return hex.slice(0, 8);
}

export type ResolveHostedCopyResult =
  | { action: "write"; path: string }
  | { action: "skip"; reason: "already_imported" }
  | { action: "skip"; reason: "no_safe_path" };

/**
 * Pick a path for the hosted duplicate that does not clobber unlike local content.
 * Reuses an existing path only when its body already matches {@link hostedContent}.
 */
export async function resolveHostedCopyDestination(
  storage: VaultStorage,
  userId: string,
  originalPath: string,
  hostedContent: string,
): Promise<ResolveHostedCopyResult> {
  for (let index = 1; index <= NUMBERED_HOSTED_COPY_SLOTS; index += 1) {
    const candidate = hostedCopyConflictPathWithIndex(originalPath, index);
    const resolved = await evaluateHostedCopyCandidate(
      storage,
      userId,
      candidate,
      hostedContent,
    );
    if (resolved) {
      return resolved;
    }
  }

  const hash = await shortContentHash(hostedContent);
  for (let attempt = 0; attempt < HASH_SUFFIX_ATTEMPTS; attempt += 1) {
    const suffix = attempt === 0 ? hash : `${hash}-${attempt}`;
    const candidate = hostedCopyConflictPathWithHashSuffix(originalPath, suffix);
    const resolved = await evaluateHostedCopyCandidate(
      storage,
      userId,
      candidate,
      hostedContent,
    );
    if (resolved) {
      return resolved;
    }
  }

  return { action: "skip", reason: "no_safe_path" };
}

async function evaluateHostedCopyCandidate(
  storage: VaultStorage,
  userId: string,
  candidate: string,
  hostedContent: string,
): Promise<ResolveHostedCopyResult | null> {
  const existing = await storage.read(userId, candidate);
  if (existing === null) {
    return { action: "write", path: candidate };
  }
  if (existing === hostedContent) {
    return { action: "skip", reason: "already_imported" };
  }
  return null;
}