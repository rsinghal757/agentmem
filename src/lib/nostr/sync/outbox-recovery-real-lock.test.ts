/**
 * Recovery of abandoned `publishing` rows is only safe when a real Web Lock
 * is held. When navigator.locks is absent, withOutboxFlushLock is a no-op and
 * immediate recovery could reset a row another concurrent flush is publishing.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey } from "nostr-tools/pure";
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
import { resetRelaySyncRuntimeForTests } from "./sync-runtime-state";
import { cancelScheduledOutboxRetry } from "./outbox-retry-scheduler";
import { withOutboxFlushLock } from "./outbox-flush-lock";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";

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

function installFifoWebLocks(): { uninstall: () => void } {
  const previousNavigator = (globalThis as { navigator?: Navigator }).navigator;
  const previousLocks = previousNavigator
    ? (previousNavigator as Navigator & { locks?: LockManager }).locks
    : undefined;

  let tail: Promise<unknown> = Promise.resolve();
  const locks: Pick<LockManager, "request"> = {
    request(name: string, optionsOrCallback: unknown, maybeCallback?: unknown) {
      const callback =
        typeof optionsOrCallback === "function"
          ? (optionsOrCallback as (lock: Lock | null) => Promise<unknown>)
          : (maybeCallback as (lock: Lock | null) => Promise<unknown>);
      const run = tail.then(() => callback({ name, mode: "exclusive" } as Lock));
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  Object.defineProperty(globalThis, "navigator", {
    value: { ...(previousNavigator ?? {}), locks } as Navigator,
    configurable: true,
    writable: true,
  });

  return {
    uninstall: () => {
      if (previousNavigator) {
        Object.defineProperty(globalThis, "navigator", {
          value: previousNavigator,
          configurable: true,
          writable: true,
        });
        Object.defineProperty(previousNavigator, "locks", {
          value: previousLocks,
          configurable: true,
          writable: true,
        });
      } else {
        Object.defineProperty(globalThis, "navigator", {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }
    },
  };
}

function clearWebLocks(): { restore: () => void } {
  const previousNavigator = (globalThis as { navigator?: Navigator }).navigator;
  const previousLocks = previousNavigator
    ? (previousNavigator as Navigator & { locks?: LockManager }).locks
    : undefined;
  if (previousNavigator) {
    Object.defineProperty(previousNavigator, "locks", {
      value: undefined,
      configurable: true,
      writable: true,
    });
  }
  return {
    restore: () => {
      if (previousNavigator) {
        Object.defineProperty(previousNavigator, "locks", {
          value: previousLocks,
          configurable: true,
          writable: true,
        });
      }
    },
  };
}

describe("outbox abandoned recovery only under real Web Lock", () => {
  let outbox: SyncOutboxStorage;
  let storage: InMemoryVaultStorage;
  let userId: string;
  let signer: MemoryNostrSigner;
  let relay: MockNostrRelay;
  let previousLocalStorage: Storage | undefined;
  let cleanupLocks: (() => void) | undefined;
  let settings: RelaySettingsV1;
  let vaultId: string;

  beforeEach(async () => {
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    cancelScheduledOutboxRetry();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();

    userId = `local-guest:recovery-lock-${randomUUID()}`;
    outbox = createTestSyncOutboxStorage(indexedDB, `outbox-recovery-lock-${randomUUID()}`);
    storage = new InMemoryVaultStorage();
    signer = new MemoryNostrSigner(generateSecretKey());
    relay = new MockNostrRelay();
    relay.start();
    settings = { version: 1, syncEnabled: true, relayUrls: [relay.url] };
    vaultId = (await reconcileSyncVaultIdentity({
      userId,
      outbox,
      signer,
      driver: globalThis.localStorage,
    }))!;
  });

  afterEach(() => {
    relay.stop();
    cancelScheduledOutboxRetry();
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    cleanupLocks?.();
    cleanupLocks = undefined;
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("withOutboxFlushLock reports heldRealLock only when navigator.locks exists", async () => {
    const cleared = clearWebLocks();
    cleanupLocks = cleared.restore;
    const without = await withOutboxFlushLock(async (ctx) => ctx.heldRealLock);
    expect(without).toBe(false);

    cleared.restore();
    const installed = installFifoWebLocks();
    cleanupLocks = installed.uninstall;
    const withLocks = await withOutboxFlushLock(async (ctx) => ctx.heldRealLock);
    expect(withLocks).toBe(true);
  });

  test("without navigator.locks, in-flight publishing row inside lease is NOT reset", async () => {
    const cleared = clearWebLocks();
    cleanupLocks = cleared.restore;

    const path = "recovery/no-lock.md";
    await storage.write(userId, path, "in flight");
    const head = await storage.getNoteHead(userId, path);
    const revisionId = head!.currentRevisionId!;
    const now = Date.now();

    await outbox.enqueue({
      userId,
      revisionId,
      vaultId,
      status: "publishing",
      attemptCount: 1,
      nextAttemptAt: now,
      relayAcks: { [relay.url]: "pending" },
    });
    const stuck = await outbox.getEntry(userId, revisionId);
    await outbox.updateEntry({
      ...stuck!,
      updatedAt: now - 500,
    });

    await flushRelayOutboxNow({
      userId,
      signer,
      settings,
      storage,
      outbox,
    });

    const row = await outbox.getEntry(userId, revisionId);
    // Must remain publishing — immediate abandoned recovery must not run.
    expect(row?.status).toBe("publishing");
    expect(row?.lastError).not.toBe("publishing_abandoned");
  });

  test("with navigator.locks, abandoned publishing row IS recovered and published", async () => {
    const installed = installFifoWebLocks();
    cleanupLocks = installed.uninstall;

    const path = "recovery/with-lock.md";
    await storage.write(userId, path, "abandoned");
    const head = await storage.getNoteHead(userId, path);
    const revisionId = head!.currentRevisionId!;
    const now = Date.now();

    await outbox.enqueue({
      userId,
      revisionId,
      vaultId,
      status: "publishing",
      attemptCount: 1,
      nextAttemptAt: now,
      relayAcks: { [relay.url]: "pending" },
    });
    const stuck = await outbox.getEntry(userId, revisionId);
    await outbox.updateEntry({
      ...stuck!,
      updatedAt: now - 500,
    });

    await flushRelayOutboxNow({
      userId,
      signer,
      settings,
      storage,
      outbox,
    });

    const row = await outbox.getEntry(userId, revisionId);
    expect(row?.status).toBe("published");
    expect(relay.events.length).toBe(1);
  });
});
