/**
 * Regression for mvp-15-step syncNow hang:
 * Expected "quiet" / Received "outbox=1 phase=Syncing (outbox pending)".
 *
 * Root cause: outbox flush could publish successfully without refreshing
 * RelaySyncStatusPanel runtime (pendingOutboxCount / phase), and concurrent
 * flushes could leave a row stuck in `publishing` behind the 2-minute lease.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import {
  createTestSyncOutboxStorage,
  type SyncOutboxStorage,
} from "./outbox-storage";
import {
  flushRelayOutboxNow,
  reconcileSyncVaultIdentity,
  resetSyncCoordinatorForTests,
} from "./sync-coordinator";
import {
  patchRelaySyncRuntime,
  readRelaySyncRuntimeSnapshot,
  resetRelaySyncRuntimeForTests,
} from "./sync-runtime-state";
import { refreshRelaySyncOutboxRuntime } from "./outbox-runtime";
import { cancelScheduledOutboxRetry } from "./outbox-retry-scheduler";

function mockLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
  };
}

describe("syncNow outbox runtime refresh (mvp-15-step flake)", () => {
  let outbox: SyncOutboxStorage;
  let storage: InMemoryVaultStorage;
  let userId: string;
  let signer: MemoryNostrSigner;
  let previousLocalStorage: Storage | undefined;
  let relay: MockNostrRelay;

  beforeEach(async () => {
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    cancelScheduledOutboxRetry();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();

    userId = `local-guest:syncnow-${randomUUID()}`;
    outbox = createTestSyncOutboxStorage(indexedDB, `outbox-syncnow-${randomUUID()}`);
    storage = new InMemoryVaultStorage();
    signer = new MemoryNostrSigner(generateSecretKey());
    relay = new MockNostrRelay();
    relay.start();
  });

  afterEach(() => {
    relay.stop();
    cancelScheduledOutboxRetry();
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("refreshRelaySyncOutboxRuntime clears Syncing (outbox pending) when empty", async () => {
    patchRelaySyncRuntime({
      phase: "syncing",
      pendingOutboxCount: 1,
      lastError: null,
    });
    expect(readRelaySyncRuntimeSnapshot().pendingOutboxCount).toBe(1);
    expect(readRelaySyncRuntimeSnapshot().phase).toBe("syncing");

    const pending = await refreshRelaySyncOutboxRuntime(userId, outbox);
    expect(pending).toBe(0);
    expect(readRelaySyncRuntimeSnapshot().pendingOutboxCount).toBe(0);
    expect(readRelaySyncRuntimeSnapshot().phase).toBe("idle");
  });

  test("abandoned publishing rows are due immediately under lock recovery", async () => {
    const now = Date.now();
    await outbox.enqueue({
      userId,
      revisionId: "rev-stuck",
      vaultId: "vault",
      status: "publishing",
      attemptCount: 1,
      nextAttemptAt: now,
      relayAcks: { [relay.url]: "pending" },
    });
    const row = await outbox.getEntry(userId, "rev-stuck");
    expect(row).not.toBeNull();
    await outbox.updateEntry({
      ...row!,
      // Still inside the 2-minute lease — lease recovery would skip this.
      updatedAt: now - 1_000,
    });

    expect(await outbox.recoverStalePublishingRows(userId, now)).toBe(0);
    expect(await outbox.recoverAbandonedPublishingRows(userId, now)).toBe(1);
    const recovered = await outbox.getEntry(userId, "rev-stuck");
    expect(recovered?.status).toBe("failed");
    expect(recovered?.lastError).toBe("publishing_abandoned");
    const due = await outbox.listDueEntries(userId, now);
    expect(due.some((entry) => entry.revisionId === "rev-stuck")).toBe(true);
  });

  test("flushRelayOutboxNow publishes and clears stale Syncing (outbox pending) UI", async () => {
    const vaultId = (await reconcileSyncVaultIdentity({
      userId,
      outbox,
      signer,
      driver: globalThis.localStorage,
    }))!;
    expect(vaultId).toBeTruthy();

    await storage.write(userId, "sync/from-a.md", "Shared via relays for Profile B.");
    const head = await storage.getNoteHead(userId, "sync/from-a.md");
    expect(head?.currentRevisionId).toBeTruthy();

    await outbox.enqueue({
      userId,
      revisionId: head!.currentRevisionId!,
      vaultId,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { [relay.url]: "pending" },
    });

    patchRelaySyncRuntime({
      phase: "syncing",
      pendingOutboxCount: 1,
      lastError: null,
    });

    await flushRelayOutboxNow({
      userId,
      signer,
      settings: { version: 1, syncEnabled: true, relayUrls: [relay.url] },
      storage,
      outbox,
    });

    const entry = await outbox.getEntry(userId, head!.currentRevisionId!);
    expect(entry?.status).toBe("published");
    const snap = readRelaySyncRuntimeSnapshot();
    expect(snap.pendingOutboxCount).toBe(0);
    expect(snap.phase).toBe("idle");
  });
});
