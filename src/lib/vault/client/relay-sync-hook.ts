import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import {
  getAccountScopedStorageDriver,
  getActiveAccountStorageDriver,
} from "@/lib/account/account-scope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { getNostrSigner } from "@/lib/nostr/signer";
import { DEFAULT_RELAY_SETTINGS, readLocalRelaySettings } from "@/lib/nostr/relay/relay-settings";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { onRevisionCommittedForSync } from "@/lib/nostr/sync/sync-coordinator";
import type { SyncOutboxStorage } from "@/lib/nostr/sync/outbox-storage";
import { getClientVaultStorage } from "./local-storage";

export type ScheduleRelaySyncOptions = {
  outbox?: SyncOutboxStorage;
  factory?: Pick<IDBFactory, "open">;
};

/** Resolve account-scoped relay settings for the committing user (never raw localStorage). */
export function readRelaySettingsForUser(userId: string) {
  const driver =
    getAccountScopedStorageDriver(userId) ?? getActiveAccountStorageDriver();
  if (!driver) {
    return { ...DEFAULT_RELAY_SETTINGS };
  }
  return readLocalRelaySettings(driver);
}

/** Awaitable path used by tests and the fire-and-forget scheduler. */
export async function enqueueRevisionForRelaySync(
  userId: string,
  revision: NoteRevision,
  options?: ScheduleRelaySyncOptions,
): Promise<void> {
  if (typeof globalThis.indexedDB === "undefined") return;
  const session = getVaultKeySession();
  if (session.hasWrappedKey() && !session.isUnlocked()) return;
  const settings = readRelaySettingsForUser(userId);
  const signer = getNostrSigner(userId);
  let storage: RevisionCapableVaultStorage | undefined;
  try {
    const clientStorage = getClientVaultStorage();
    if (isRevisionCapableStorage(clientStorage)) {
      storage = clientStorage;
    }
  } catch {
    storage = undefined;
  }
  await onRevisionCommittedForSync({
    userId,
    revision,
    signer,
    settings,
    storage,
    outbox: options?.outbox,
    factory: options?.factory,
  });
}

/** Fire-and-forget relay outbox enqueue after a local revision commit. */
export function scheduleRelaySyncAfterRevision(
  userId: string,
  revision: NoteRevision,
  options?: ScheduleRelaySyncOptions,
): void {
  void enqueueRevisionForRelaySync(userId, revision, options).catch(() => {
    // Outbox row remains for retry; avoid surfacing transient relay errors in UI.
  });
}
