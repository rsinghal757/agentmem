/**
 * Server-side guard: local-first vaults must not persist chat plaintext
 * (including tool outputs / note bodies) to hosted Postgres.
 */
export function shouldRejectHostedChatPersistence(vaultMode: unknown): boolean {
  return vaultMode === "local";
}

export const LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR = {
  error: "LOCAL_CHAT_ONLY" as const,
  message:
    "Local vault chat must persist on-device; hosted chat history and thread writes are disabled.",
};

/**
 * Detect request bodies that would ship private vault material without an
 * explicit client consent path having already passed. Used in tests and as a
 * serialization audit helper for `/api/chat` payloads.
 */
export function requestBodyContainsPrivateVaultMaterial(body: unknown): boolean {
  if (!body || typeof body !== "object") {
    return false;
  }
  const record = body as Record<string, unknown>;
  if (
    typeof record.localVaultContext === "string" &&
    record.localVaultContext.trim().length > 0
  ) {
    return true;
  }
  if (!Array.isArray(record.messages)) {
    return false;
  }
  for (const message of record.messages) {
    if (!message || typeof message !== "object") {
      continue;
    }
    const parts = (message as { parts?: unknown }).parts;
    if (!Array.isArray(parts)) {
      continue;
    }
    for (const part of parts) {
      if (!part || typeof part !== "object") {
        continue;
      }
      const typed = part as {
        type?: string;
        output?: unknown;
        result?: unknown;
      };
      if (
        typeof typed.type === "string" &&
        typed.type.startsWith("tool-") &&
        (typed.output !== undefined || typed.result !== undefined)
      ) {
        return true;
      }
    }
  }
  return false;
}
