import type { NostrSigner } from "@/types/nostr-signer";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import { flushRelayOutboxNow } from "./sync-coordinator";

const OUTBOX_LOCK_NAME = "agentmem-relay-outbox-flush";

let retryTimer: ReturnType<typeof setTimeout> | null = null;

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

/** Schedule a single outbox flush after the earliest due `nextAttemptAt` (best-effort). */
export function scheduleOutboxRetryAfterBackoff(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  delayMs: number;
}): void {
  cancelScheduledOutboxRetry();
  const delay = Math.max(1_000, input.delayMs);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void withOutboxFlushLock(() =>
      flushRelayOutboxNow({
        userId: input.userId,
        signer: input.signer,
        settings: input.settings,
        storage: input.storage,
      }),
    ).catch(() => {
      // Outbox rows remain; lifecycle interval will retry.
    });
  }, delay);
}

export async function runOutboxFlushLocked(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
}): Promise<void> {
  await withOutboxFlushLock(() =>
    flushRelayOutboxNow({
      userId: input.userId,
      signer: input.signer,
      settings: input.settings,
      storage: input.storage,
    }),
  );
}