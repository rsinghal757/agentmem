"use client";

import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import {
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
  getAccountScopedStorageDriver,
} from "@/lib/account/account-scope";
import { getNostrSigner } from "@/lib/nostr/signer";
import { DEFAULT_RELAY_SETTINGS, readLocalRelaySettings } from "@/lib/nostr/relay/relay-settings";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { getClientVaultStorage } from "./local-storage";
import { readOfflineVaultUserId } from "./offline-vault-user";

export type ClientRelaySyncContext = {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
};

/** Read sync consent, relays, signer, and storage at call time (timers / online / interval). */
export function resolveClientRelaySyncContext(): ClientRelaySyncContext | null {
  const userId = getActiveAccountUserId() ?? readOfflineVaultUserId();
  const signer = getNostrSigner(userId);
  const storage = getClientVaultStorage();
  if (!userId || !signer || !isRevisionCapableStorage(storage)) {
    return null;
  }

  const driver =
    getAccountScopedStorageDriver(userId) ?? getActiveAccountStorageDriver();
  const settings = driver
    ? readLocalRelaySettings(driver)
    : { ...DEFAULT_RELAY_SETTINGS };

  return { userId, signer, settings, storage };
}