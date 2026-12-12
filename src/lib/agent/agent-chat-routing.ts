import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import { getThreadId } from "@/lib/utils";

/**
 * Deterministic AI SDK `useChat` id for vault + user + thread.
 * `vaultCacheKey` already encodes vault mode, userId, and lock epoch
 * (see VaultModeProvider); pairing it with threadId forces Chat remount
 * whenever any of those change — mirroring note-editor remount keys.
 */
export function buildAgentChatInstanceId(
  vaultCacheKey: string,
  threadId: string,
): string {
  return `${vaultCacheKey}::${getThreadId(threadId)}`;
}

export type AgentChatRoutingTarget = {
  userId: string;
  vaultCacheKey: string;
  threadId: string;
  vaultMode: VaultPersistenceMode;
};

/**
 * Mirrors `@ai-sdk/react` useChat remount rules:
 * Chat is recreated only when an `id` option is provided and differs.
 * Without a composite id, vault/user/thread switches leave the prior
 * Chat instance (and its captured transport) alive.
 */
export function shouldRecreateAiSdkChatInstance(options: {
  previousChatId: string | undefined;
  nextChatId: string | undefined;
}): boolean {
  return (
    options.nextChatId !== undefined &&
    options.previousChatId !== options.nextChatId
  );
}

/** True when an in-flight stream/tool callback belongs to a superseded chat. */
export function isSupersededChatGeneration(
  activeGeneration: number,
  callbackGeneration: number,
): boolean {
  return callbackGeneration !== activeGeneration;
}

/**
 * Callbacks from a mounted chat session stay live while the session is active
 * and still targeting the same vault/user/thread. Strict Mode effect replay
 * must restore `sessionActive` on setup; generation is not bumped on cleanup.
 */
export function shouldApplyMountedChatCallback(options: {
  sessionActive: boolean;
  active: Pick<AgentChatRoutingTarget, "userId" | "vaultCacheKey" | "threadId">;
  mounted: Pick<AgentChatRoutingTarget, "userId" | "vaultCacheKey" | "threadId">;
}): boolean {
  return (
    options.sessionActive && routingTargetsMatch(options.active, options.mounted)
  );
}

export function routingTargetsMatch(
  left: Pick<AgentChatRoutingTarget, "userId" | "vaultCacheKey" | "threadId">,
  right: Pick<AgentChatRoutingTarget, "userId" | "vaultCacheKey" | "threadId">,
): boolean {
  return (
    left.userId === right.userId &&
    left.vaultCacheKey === right.vaultCacheKey &&
    left.threadId === right.threadId
  );
}

/**
 * vaultCacheKey format from VaultModeProvider:
 * `${mode}:${userId|signed-out}:lk${lockEpoch}`
 */
export function userIdFromVaultCacheKey(vaultCacheKey: string): string | null {
  const parts = vaultCacheKey.split(":");
  if (parts.length < 3) {
    return null;
  }
  const userId = parts.slice(1, -1).join(":");
  if (!userId || userId === "signed-out") {
    return null;
  }
  return userId;
}

export type ChatRequestRoutingValidation =
  | {
      ok: true;
      userId: string;
      vaultCacheKey: string;
      threadId: string;
      vaultMode: VaultPersistenceMode;
    }
  | {
      ok: false;
      status: 400 | 403;
      error: string;
      message: string;
    };

/**
 * Server-side check: client-claimed vault/user/thread must match the
 * authenticated session. Rejects mismatched or stale-vault targets.
 */
export function validateChatRequestRouting(input: {
  authenticatedUserId: string;
  claimedUserId: unknown;
  claimedVaultCacheKey: unknown;
  claimedThreadId: unknown;
  claimedVaultMode: unknown;
}): ChatRequestRoutingValidation {
  const vaultMode =
    input.claimedVaultMode === "local" || input.claimedVaultMode === "hosted"
      ? input.claimedVaultMode
      : null;
  if (!vaultMode) {
    return {
      ok: false,
      status: 400,
      error: "INVALID_VAULT_MODE",
      message: "Chat request must include a valid vaultMode.",
    };
  }

  if (typeof input.claimedUserId !== "string" || !input.claimedUserId) {
    return {
      ok: false,
      status: 400,
      error: "MISSING_USER_ID",
      message: "Chat request must include the active userId.",
    };
  }
  if (input.claimedUserId !== input.authenticatedUserId) {
    return {
      ok: false,
      status: 403,
      error: "USER_MISMATCH",
      message: "Chat request userId does not match the authenticated session.",
    };
  }

  if (
    typeof input.claimedVaultCacheKey !== "string" ||
    !input.claimedVaultCacheKey
  ) {
    return {
      ok: false,
      status: 400,
      error: "MISSING_VAULT_CACHE_KEY",
      message: "Chat request must include the active vaultCacheKey.",
    };
  }

  const vaultUser = userIdFromVaultCacheKey(input.claimedVaultCacheKey);
  if (!vaultUser || vaultUser !== input.authenticatedUserId) {
    return {
      ok: false,
      status: 403,
      error: "VAULT_MISMATCH",
      message:
        "Chat request vaultCacheKey does not match the authenticated session.",
    };
  }

  if (
    !input.claimedVaultCacheKey.startsWith(`${vaultMode}:`)
  ) {
    return {
      ok: false,
      status: 403,
      error: "VAULT_MODE_MISMATCH",
      message: "Chat request vaultMode does not match vaultCacheKey.",
    };
  }

  if (typeof input.claimedThreadId !== "string" || !input.claimedThreadId.trim()) {
    return {
      ok: false,
      status: 400,
      error: "MISSING_THREAD_ID",
      message: "Chat request must include the active threadId.",
    };
  }

  return {
    ok: true,
    userId: input.authenticatedUserId,
    vaultCacheKey: input.claimedVaultCacheKey,
    threadId: getThreadId(input.claimedThreadId),
    vaultMode,
  };
}
