"use client";

import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { runRelaySyncCycle, withRelaySyncCycleLock } from "@/lib/nostr/sync/multi-device-sync";
import { ensurePersistedNostrSignerLoaded } from "@/lib/nostr/signer";
import { cancelScheduledOutboxRetry } from "@/lib/nostr/sync/outbox-retry-scheduler";
import { revalidateVaultCachesForPaths } from "./revalidate-vault-swr";
import { readOfflineVaultCacheKey } from "./vault-cache-key";
import { resolveClientRelaySyncContext } from "./relay-sync-context";
import { markRelaySyncOffline } from "@/lib/nostr/sync/sync-runtime-state";

const RELAY_PULL_INTERVAL_MS = 60_000;

let activeCleanup: (() => void) | null = null;
let syncCycleInFlight: Promise<void> | null = null;
let syncLifecycleGeneration = 0;

async function runRelaySyncCycleOnce(options?: { forceFullReconciliation?: boolean }): Promise<void> {
  // Wait out any in-flight cycle, then start a fresh one with the requested options.
  // Manual "Sync now" always needs forceFullReconciliation and must not no-op on a
  // background kick that started without it.
  while (syncCycleInFlight) {
    await syncCycleInFlight;
  }
  const generation = syncLifecycleGeneration;
  const forceFullHistory = options?.forceFullReconciliation === true;
  syncCycleInFlight = (async () => {
    const userId = getActiveAccountUserId();
    if (!userId) return;
    await ensurePersistedNostrSignerLoaded(userId);
    if (generation !== syncLifecycleGeneration) return;
    if (typeof globalThis.navigator !== "undefined" && globalThis.navigator.onLine === false) {
      markRelaySyncOffline();
      return;
    }
    const ctx = resolveClientRelaySyncContext();
    if (!ctx || !ctx.settings.syncEnabled || ctx.settings.relayUrls.length === 0) return;
    if (generation !== syncLifecycleGeneration || ctx.userId !== userId) return;

    await withRelaySyncCycleLock(async () => {
      if (generation !== syncLifecycleGeneration) return;
      const result = await runRelaySyncCycle({
        userId: ctx.userId,
        signer: ctx.signer,
        settings: ctx.settings,
        storage: ctx.storage,
        forceFullHistory,
      });
      if (generation !== syncLifecycleGeneration) return;
      const vaultCacheKey = readOfflineVaultCacheKey();
      if (vaultCacheKey && result.appliedPaths.length > 0) {
        await revalidateVaultCachesForPaths(vaultCacheKey, result.appliedPaths);
      }
    });
  })().finally(() => {
    syncCycleInFlight = null;
  });
  await syncCycleInFlight;
}

/** Starts pull/flush on interval, when coming online / visible, and once immediately. */
export function ensureClientRelaySyncLifecycle(): () => void {
  if (activeCleanup) return activeCleanup;
  if (typeof globalThis.window === "undefined") return () => {};

  const kick = () => {
    void runRelaySyncCycleOnce();
  };

  const onOnline = () => kick();
  const onVisibility = () => {
    if (globalThis.document.visibilityState === "visible") kick();
  };

  globalThis.window.addEventListener("online", onOnline);
  globalThis.document.addEventListener("visibilitychange", onVisibility);
  const interval = globalThis.setInterval(kick, RELAY_PULL_INTERVAL_MS);
  kick();

  const cleanup = () => {
    syncLifecycleGeneration += 1;
    globalThis.window.removeEventListener("online", onOnline);
    globalThis.document.removeEventListener("visibilitychange", onVisibility);
    globalThis.clearInterval(interval);
    cancelScheduledOutboxRetry();
    activeCleanup = null;
  };
  activeCleanup = cleanup;
  return cleanup;
}

/** Stop timers/subscriptions immediately (account teardown). */
export function stopClientRelaySyncLifecycle(): void {
  if (activeCleanup) {
    activeCleanup();
  } else {
    syncLifecycleGeneration += 1;
    cancelScheduledOutboxRetry();
  }
}

/** Manual "Sync now" from settings — same cycle as lifecycle scheduler. */
/** Manual sync always runs full reconciliation to recover delayed/offline revisions. */
export function runClientRelaySyncNow(): Promise<void> {
  return runRelaySyncCycleOnce({ forceFullReconciliation: true });
}