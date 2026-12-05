import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { getNostrSigner } from "@/lib/nostr/signer";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  onRevisionCommittedForSync,
  readClientRelaySettings,
} from "@/lib/nostr/sync/sync-coordinator";
import { getClientVaultStorage } from "./local-storage";

/** Fire-and-forget relay outbox enqueue after a local revision commit. */
export function scheduleRelaySyncAfterRevision(
  userId: string,
  revision: NoteRevision,
): void {
  if (typeof globalThis.indexedDB === "undefined") return;
  const session = getVaultKeySession();
  if (session.hasWrappedKey() && !session.isUnlocked()) return;
  const settings =
    typeof globalThis.localStorage !== "undefined"
      ? readClientRelaySettings(globalThis.localStorage)
      : { version: 1 as const, syncEnabled: false, relayUrls: [] };
  const signer = getNostrSigner();
  let storage: RevisionCapableVaultStorage | undefined;
  try {
    const clientStorage = getClientVaultStorage();
    if (isRevisionCapableStorage(clientStorage)) {
      storage = clientStorage;
    }
  } catch {
    storage = undefined;
  }
  void onRevisionCommittedForSync({ userId, revision, signer, settings, storage }).catch(() => {
    // Outbox row remains for retry; avoid surfacing transient relay errors in UI.
  });
}