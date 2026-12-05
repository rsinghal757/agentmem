import type { RevisionCapableVaultStorage } from "@/types/vault";
import { resolveClientRelaySyncContext } from "@/lib/vault/client/relay-sync-context";
import { flushRelayOutboxNow } from "./sync-coordinator";

const OUTBOX_LOCK_NAME = "agentmem-relay-outbox-flush";

let retryTimer: ReturnType<typeof setTimeout> | null = null;

type OutboxFlushFn = typeof flushRelayOutboxNow;
let outboxFlushImpl: OutboxFlushFn = flushRelayOutboxNow;
type ContextResolver = typeof resolveClientRelaySyncContext;
let contextResolverImpl: ContextResolver = resolveClientRelaySyncContext;

export function setOutboxRetryDepsForTests(input: {
  flush?: OutboxFlushFn;
  resolveContext?: ContextResolver;
}): void {
  if (input.flush) outboxFlushImpl = input.flush;
  if (input.resolveContext) contextResolverImpl = input.resolveContext;
}

export function resetOutboxRetryDepsForTests(): void {
  outboxFlushImpl = flushRelayOutboxNow;
  contextResolverImpl = resolveClientRelaySyncContext;
}

async function withOutboxFlushLock<T>(fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(OUTBOX_LOCK_NAME, () => fn());
  }
  return fn();
}

export function cancelScheduledOutboxRetry(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

async function flushOutboxWithFreshContext(userId: string, storage: RevisionCapableVaultStorage): Promise<void> {
  const ctx = contextResolverImpl();
  if (!ctx || ctx.userId !== userId) return;
  if (!ctx.settings.syncEnabled || ctx.settings.relayUrls.length === 0) return;
  await outboxFlushImpl({
    userId: ctx.userId,
    signer: ctx.signer,
    settings: ctx.settings,
    storage,
  });
}

/** Schedule a single outbox flush after the earliest due `nextAttemptAt` (best-effort). */
export function scheduleOutboxRetryAfterBackoff(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
  delayMs: number;
}): void {
  cancelScheduledOutboxRetry();
  const delay = Math.max(1_000, input.delayMs);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void withOutboxFlushLock(() => flushOutboxWithFreshContext(input.userId, input.storage)).catch(
      () => {
        // Outbox rows remain; lifecycle interval will retry.
      },
    );
  }, delay);
}

export async function runOutboxFlushLocked(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
}): Promise<void> {
  await withOutboxFlushLock(() => flushOutboxWithFreshContext(input.userId, input.storage));
}