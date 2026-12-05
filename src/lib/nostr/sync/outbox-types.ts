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
  nostrEventId: string;
  publishedAt: number;
};

export function outboxEntryKey(userId: string, revisionId: string): string {
  return `${userId}\0outbox\0${revisionId}`;
}

export function publishedRecordKey(userId: string, revisionId: string): string {
  return `${userId}\0published\0${revisionId}`;
}

export const OUTBOX_BACKOFF_BASE_MS = 2_000;

export const OUTBOX_BACKOFF_MAX_MS = 5 * 60_000;

export function computeNextBackoffMs(attemptCount: number): number {
  const exp = Math.min(attemptCount, 8);
  return Math.min(OUTBOX_BACKOFF_BASE_MS * 2 ** exp, OUTBOX_BACKOFF_MAX_MS);
}