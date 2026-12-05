import type { NoteRevision } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import {
  assertRevisionEventOpaque,
  buildSignedRevisionEvent,
} from "@/lib/nostr/relay/event-builder";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import { SyncOutboxStorage } from "./outbox-storage";
import type { RelayPublisher } from "./relay-publisher";
import { allRelayAcksOk, computeNextBackoffMs, relaysPendingDelivery } from "./outbox-types";
import { assertRevisionSafeForRelayPublish } from "./relay-publish-guard";

export type OutboxFlushResult =
  | { outcome: "skipped"; reason: string }
  | { outcome: "published"; revisionId: string; nostrEventId: string }
  | { outcome: "failed"; revisionId: string; error: string };

export async function enqueueRevisionOutbox(input: {
  outbox: SyncOutboxStorage;
  userId: string;
  vaultId: string;
  revisionId: string;
  relayUrls: string[];
}): Promise<void> {
  const relayAcks = Object.fromEntries(input.relayUrls.map((url) => [url, "pending" as const]));
  await input.outbox.enqueue({
    userId: input.userId,
    revisionId: input.revisionId,
    vaultId: input.vaultId,
    status: "pending",
    attemptCount: 0,
    nextAttemptAt: Date.now(),
    relayAcks,
  });
}

export async function flushOutboxEntry(input: {
  outbox: SyncOutboxStorage;
  publisher: RelayPublisher;
  signer: NostrSigner;
  authorPubkeyHex: string;
  settings: RelaySettingsV1;
  userId: string;
  revision: NoteRevision;
  vaultId: string;
}): Promise<OutboxFlushResult> {
  if (!input.settings.syncEnabled) {
    return { outcome: "skipped", reason: "sync_disabled" };
  }
  const relayUrls = [...input.settings.relayUrls];
  if (relayUrls.length === 0) {
    return { outcome: "skipped", reason: "no_relays" };
  }

  const existingEventId = await input.outbox.getPublishedEventId(
    input.userId,
    input.revision.revisionId,
  );
  if (existingEventId) {
    return {
      outcome: "published",
      revisionId: input.revision.revisionId,
      nostrEventId: existingEventId,
    };
  }

  const entry = await input.outbox.getEntry(input.userId, input.revision.revisionId);
  if (!entry) {
    return { outcome: "skipped", reason: "missing_outbox_row" };
  }
  if (entry.status === "published") {
    return {
      outcome: "published",
      revisionId: input.revision.revisionId,
      nostrEventId: entry.nostrEventId ?? "",
    };
  }

  const pendingRelays = relaysPendingDelivery(relayUrls, entry.relayAcks);
  if (pendingRelays.length === 0 && entry.nostrEventId) {
    await input.outbox.markPublished({
      userId: input.userId,
      revisionId: input.revision.revisionId,
      nostrEventId: entry.nostrEventId,
      relayAcks: entry.relayAcks,
    });
    return {
      outcome: "published",
      revisionId: input.revision.revisionId,
      nostrEventId: entry.nostrEventId,
    };
  }

  if (entry.nextAttemptAt > Date.now()) {
    return { outcome: "skipped", reason: "backoff" };
  }

  await input.outbox.transitionStatus(input.userId, input.revision.revisionId, "publishing", {
    attemptCount: entry.attemptCount + 1,
  });

  try {
    assertRevisionSafeForRelayPublish(input.revision);
    const { event } = await buildSignedRevisionEvent({
      signer: input.signer,
      authorPubkeyHex: input.authorPubkeyHex,
      vaultId: input.vaultId,
      revision: input.revision,
      created_at: Math.floor(input.revision.timestamp / 1000),
    });
    assertRevisionEventOpaque(event, [input.revision.path]);

    const targets = relaysPendingDelivery(relayUrls, entry.relayAcks);
    const acks = await input.publisher.publish(event, { relayUrls: targets });
    const relayAcks = { ...entry.relayAcks };
    for (const ack of acks) {
      relayAcks[ack.relayUrl] = ack.ok ? "ok" : "failed";
    }

    if (allRelayAcksOk(relayUrls, relayAcks)) {
      await input.outbox.markPublished({
        userId: input.userId,
        revisionId: input.revision.revisionId,
        nostrEventId: event.id,
        relayAcks,
      });
      return {
        outcome: "published",
        revisionId: input.revision.revisionId,
        nostrEventId: event.id,
      };
    }

    const message = acks
      .filter((ack) => !ack.ok)
      .map((ack) => `${ack.relayUrl}:${ack.message}`)
      .join("; ");
    await input.outbox.markPartialDelivery({
      userId: input.userId,
      revisionId: input.revision.revisionId,
      nostrEventId: event.id,
      relayAcks,
      lastError: message || "partial_relay_delivery",
      nextAttemptAt: Date.now() + computeNextBackoffMs(entry.attemptCount + 1),
    });
    return { outcome: "failed", revisionId: input.revision.revisionId, error: message };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await input.outbox.transitionStatus(input.userId, input.revision.revisionId, "failed", {
      lastError: message,
      nextAttemptAt: Date.now() + computeNextBackoffMs(entry.attemptCount + 1),
    });
    return { outcome: "failed", revisionId: input.revision.revisionId, error: message };
  }
}

export async function flushDueOutbox(input: {
  outbox: SyncOutboxStorage;
  publisher: RelayPublisher;
  signer: NostrSigner;
  authorPubkeyHex: string;
  settings: RelaySettingsV1;
  userId: string;
  vaultId: string;
  loadRevision: (revisionId: string) => Promise<NoteRevision | null>;
}): Promise<OutboxFlushResult[]> {
  const due = await input.outbox.listDueEntries(input.userId);
  const results: OutboxFlushResult[] = [];
  for (const row of due) {
    if (row.vaultId !== input.vaultId) {
      results.push({ outcome: "skipped", reason: "vault_mismatch" });
      continue;
    }
    const revision = await input.loadRevision(row.revisionId);
    if (!revision) {
      results.push({ outcome: "skipped", reason: "revision_missing" });
      continue;
    }
    results.push(
      await flushOutboxEntry({
        outbox: input.outbox,
        publisher: input.publisher,
        signer: input.signer,
        authorPubkeyHex: input.authorPubkeyHex,
        settings: input.settings,
        userId: input.userId,
        revision,
        vaultId: input.vaultId,
      }),
    );
  }
  return results;
}