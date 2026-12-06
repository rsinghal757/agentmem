"use client";

import {
  ensureSyncOutboxAncestors,
  pullRevisionsFromRelays,
} from "@/lib/nostr/sync/sync-coordinator";
import { ensurePersistedNostrSignerLoaded } from "@/lib/nostr/signer";
import { cancelScheduledOutboxRetry, runOutboxFlushLocked } from "@/lib/nostr/sync/outbox-retry-scheduler";
import { revalidateVaultCachesForPaths } from "./revalidate-vault-swr";
import { readOfflineVaultCacheKey } from "./vault-cache-key";
import { resolveClientRelaySyncContext } from "./relay-sync-context";

const RELAY_PULL_INTERVAL_MS = 60_000;

let activeCleanup: (() => void) | null = null;

async function runRelaySyncCycle(): Promise<void> {
  await ensurePersistedNostrSignerLoaded();
  const ctx = resolveClientRelaySyncContext();
  if (!ctx || !ctx.settings.syncEnabled || ctx.settings.relayUrls.length === 0) return;

  const { userId, signer, settings, storage } = ctx;

  await ensureSyncOutboxAncestors({ userId, storage, settings, signer });
  await runOutboxFlushLocked({ userId, storage });
  const pull = await pullRevisionsFromRelays({ userId, signer, settings, storage });
  const vaultCacheKey = readOfflineVaultCacheKey();
  if (vaultCacheKey && pull.appliedPaths.length > 0) {
    await revalidateVaultCachesForPaths(vaultCacheKey, pull.appliedPaths);
  }
  await runOutboxFlushLocked({ userId, storage });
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