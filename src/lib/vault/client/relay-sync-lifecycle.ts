"use client";

import type { RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import { getNostrSigner } from "@/lib/nostr/signer";
import {
  ensureSyncOutboxAncestors,
  pullRevisionsFromRelays,
  readClientRelaySettings,
} from "@/lib/nostr/sync/sync-coordinator";
import { cancelScheduledOutboxRetry, runOutboxFlushLocked } from "@/lib/nostr/sync/outbox-retry-scheduler";
import { getClientVaultStorage } from "./local-storage";
import { readOfflineVaultUserId } from "./offline-vault-user";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";

const RELAY_PULL_INTERVAL_MS = 60_000;

let activeCleanup: (() => void) | null = null;

async function runRelaySyncCycle(): Promise<void> {
  const userId = readOfflineVaultUserId();
  const signer = getNostrSigner();
  const storage = getClientVaultStorage();
  if (!userId || !signer || !isRevisionCapableStorage(storage)) return;

  const settings =
    typeof globalThis.localStorage !== "undefined"
      ? readClientRelaySettings(globalThis.localStorage)
      : { version: 1 as const, syncEnabled: false, relayUrls: [] };
  if (!settings.syncEnabled || settings.relayUrls.length === 0) return;

  await ensureSyncOutboxAncestors({ userId, storage, settings });
  await runOutboxFlushLocked({ userId, signer, settings, storage });
  await pullRevisionsFromRelays({ userId, signer, settings, storage });
  await runOutboxFlushLocked({ userId, signer, settings, storage });
}

/** Starts pull/flush on interval, when coming online, and once immediately. */
export function ensureClientRelaySyncLifecycle(): () => void {
  if (activeCleanup) return activeCleanup;
  if (typeof globalThis.window === "undefined") return () => {};

  const onOnline = () => {
    void runRelaySyncCycle();
  };
  globalThis.window.addEventListener("online", onOnline);
  const interval = globalThis.setInterval(() => {
    void runRelaySyncCycle();
  }, RELAY_PULL_INTERVAL_MS);
  void runRelaySyncCycle();

  const cleanup = () => {
    globalThis.window.removeEventListener("online", onOnline);
    globalThis.clearInterval(interval);
    cancelScheduledOutboxRetry();
    activeCleanup = null;
  };
  activeCleanup = cleanup;
  return cleanup;
}