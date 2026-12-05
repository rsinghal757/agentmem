"use client";

import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import { getNostrSigner } from "@/lib/nostr/signer";
import { readLocalRelaySettings } from "@/lib/nostr/relay/relay-settings";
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
  const userId = readOfflineVaultUserId();
  const signer = getNostrSigner();
  const storage = getClientVaultStorage();
  if (!userId || !signer || !isRevisionCapableStorage(storage)) {
    return null;
  }

  const settings =
    typeof globalThis.localStorage !== "undefined"
      ? readLocalRelaySettings(globalThis.localStorage)
      : { version: 1 as const, syncEnabled: false, relayUrls: [] };

  return { userId, signer, settings, storage };
}