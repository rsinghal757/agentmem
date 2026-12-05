import type { NoteRevision } from "@/types/vault";
import { getNostrSigner } from "@/lib/nostr/signer";
import {
  onRevisionCommittedForSync,
  readClientRelaySettings,
} from "@/lib/nostr/sync/sync-coordinator";

/** Fire-and-forget relay outbox enqueue after a local revision commit. */
export function scheduleRelaySyncAfterRevision(
  userId: string,
  revision: NoteRevision,
): void {
  if (typeof globalThis.indexedDB === "undefined") return;
  const settings =
    typeof globalThis.localStorage !== "undefined"
      ? readClientRelaySettings(globalThis.localStorage)
      : { version: 1 as const, syncEnabled: false, relayUrls: [] };
  const signer = getNostrSigner();
  void onRevisionCommittedForSync({ userId, revision, signer, settings }).catch(() => {
    // Outbox row remains for retry; avoid surfacing transient relay errors in UI.
  });
}