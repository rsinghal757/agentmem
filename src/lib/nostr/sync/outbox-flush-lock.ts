const OUTBOX_LOCK_NAME = "agentmem-relay-outbox-flush";

export type OutboxFlushLockContext = {
  /**
   * True only when `navigator.locks.request` actually granted this critical
   * section. When Web Locks are unavailable the wrapper is a no-op and callers
   * must not treat leftover `publishing` rows as abandoned.
   */
  heldRealLock: boolean;
};

/**
 * Serialize outbox publish attempts. Concurrent flushes previously raced:
 * one transitioned a row to `publishing` while another skipped it for the
 * 2-minute lease, leaving Sync now with stale `outbox=1` / Syncing phase.
 */
export async function withOutboxFlushLock<T>(
  fn: (ctx: OutboxFlushLockContext) => Promise<T>,
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(OUTBOX_LOCK_NAME, () => fn({ heldRealLock: true }));
  }
  return fn({ heldRealLock: false });
}
