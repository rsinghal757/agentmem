const MAX_DECRYPT_FAILURES = 3;

type FailureRecord = {
  count: number;
  fingerprint: string;
};

const failuresByEventId = new Map<string, FailureRecord>();

export function relayDecryptFingerprint(pubkeyHex: string, vaultId: string): string {
  return `${pubkeyHex}:${vaultId}`;
}

export function resetRelayDecryptQuarantineForFingerprint(fingerprint: string): void {
  for (const [eventId, record] of failuresByEventId.entries()) {
    if (record.fingerprint === fingerprint) {
      failuresByEventId.delete(eventId);
    }
  }
}

export function resetRelayDecryptQuarantine(): void {
  failuresByEventId.clear();
}

export function resetRelayDecryptQuarantineForTests(): void {
  resetRelayDecryptQuarantine();
}

/** Record a decrypt failure; returns true when the event is quarantined (ignored for cursor clamp). */
export function recordRelayDecryptFailure(eventId: string, fingerprint: string): boolean {
  const existing = failuresByEventId.get(eventId);
  if (existing && existing.fingerprint !== fingerprint) {
    failuresByEventId.set(eventId, { fingerprint, count: 1 });
    return false;
  }
  const next = (existing?.count ?? 0) + 1;
  failuresByEventId.set(eventId, { fingerprint, count: next });
  return next >= MAX_DECRYPT_FAILURES;
}

export function isRelayDecryptQuarantined(eventId: string, fingerprint: string): boolean {
  const record = failuresByEventId.get(eventId);
  return (
    record != null &&
    record.fingerprint === fingerprint &&
    record.count >= MAX_DECRYPT_FAILURES
  );
}

export function clearRelayDecryptFailure(eventId: string): void {
  failuresByEventId.delete(eventId);
}

export function relayDecryptQuarantineSizeForTests(): number {
  return failuresByEventId.size;
}