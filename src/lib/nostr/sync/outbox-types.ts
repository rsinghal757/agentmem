export type OutboxEntryStatus = "pending" | "publishing" | "published" | "failed";

export type RelayAckState = "pending" | "ok" | "failed";

export type OutboxEntryV1 = {
  key: string;
  userId: string;
  revisionId: string;
  vaultId: string;
  status: OutboxEntryStatus;
  attemptCount: number;
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  nostrEventId?: string;
  relayAcks: Record<string, RelayAckState>;
  lastError?: string;
};

export type PublishedRevisionRecordV1 = {
  key: string;
  userId: string;
  revisionId: string;
  /** Per-relay publication ledger (v7+). Omitted on legacy v6 rows during migration. */
  relayUrl?: string;
  nostrEventId: string;
  publishedAt: number;
};

export function outboxEntryKey(userId: string, revisionId: string): string {
  return `${userId}\0outbox\0${revisionId}`;
}

export function publishedRecordKey(userId: string, revisionId: string): string {
  return `${userId}\0published\0${revisionId}`;
}

export function publishedRelayRecordKey(
  userId: string,
  revisionId: string,
  relayUrl: string,
): string {
  return `${userId}\0published\0${revisionId}\0${relayUrl}`;
}

/** Relays in the current settings list that still need a successful publish ack. */
export function relaysMissingPublication(
  relayUrls: string[],
  relayAcks: Record<string, RelayAckState> | undefined,
): string[] {
  const acks = relayAcks ?? {};
  return relayUrls.filter((url) => acks[url] !== "ok");
}

export const OUTBOX_BACKOFF_BASE_MS = 2_000;

export const OUTBOX_BACKOFF_MAX_MS = 5 * 60_000;

/** Rows stuck in `publishing` longer than this are eligible for retry. */
export const OUTBOX_PUBLISHING_LEASE_MS = 2 * 60_000;

export function allRelayAcksOk(
  relayUrls: string[],
  relayAcks: Record<string, RelayAckState>,
): boolean {
  return relayUrls.every((url) => relayAcks[url] === "ok");
}

export function relaysPendingDelivery(
  relayUrls: string[],
  relayAcks: Record<string, RelayAckState>,
): string[] {
  return relayUrls.filter((url) => relayAcks[url] !== "ok");
}

export function computeNextBackoffMs(attemptCount: number): number {
  const exp = Math.min(attemptCount, 8);
  return Math.min(OUTBOX_BACKOFF_BASE_MS * 2 ** exp, OUTBOX_BACKOFF_MAX_MS);
}