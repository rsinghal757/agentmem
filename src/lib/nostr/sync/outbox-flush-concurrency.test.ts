/**
 * Regression: concurrent flushRelayOutboxNow + onRevisionCommittedForSync must
 * serialize via withOutboxFlushLock so each revision publishes exactly once.
 * Bun has no navigator.locks — without a faithful fake, the lock is a no-op
 * and these races are invisible to CI.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { resetVaultKeySessionForTests, VaultKeySession } from "@/lib/crypto/vault-session";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import { OXMEM_TAG_REVISION } from "@/lib/nostr/relay/constants";
import {
  createTestSyncOutboxStorage,
  type SyncOutboxStorage,
} from "./outbox-storage";
import {
  flushRelayOutboxNow,
  onRevisionCommittedForSync,
  reconcileSyncVaultIdentity,
  resetSyncCoordinatorForTests,
} from "./sync-coordinator";
import { resetRelaySyncRuntimeForTests } from "./sync-runtime-state";
import { cancelScheduledOutboxRetry } from "./outbox-retry-scheduler";
import type { NoteRevision } from "@/types/vault";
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

/** Exclusive FIFO fake matching navigator.locks.request(name, callback). */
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
      // Keep the queue moving even if a holder rejects.
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  const navigatorStub = { ...(previousNavigator ?? {}), locks } as Navigator;
  Object.defineProperty(globalThis, "navigator", {
    value: navigatorStub,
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

function revisionIdFromEvent(event: { tags: string[][] }): string | undefined {
  return event.tags.find((tag) => tag[0] === OXMEM_TAG_REVISION)?.[1];
}

function countEventsByRevision(events: { id: string; tags: string[][] }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of events) {
    const revisionId = revisionIdFromEvent(event);
    if (!revisionId) continue;
    counts.set(revisionId, (counts.get(revisionId) ?? 0) + 1);
  }
  return counts;
}

describe("outbox flush concurrency (Web Lock serialization)", () => {
  let outbox: SyncOutboxStorage;
  let storage: InMemoryVaultStorage;
  let userId: string;
  let signer: MemoryNostrSigner;
  let relay: MockNostrRelay;
  let previousLocalStorage: Storage | undefined;
  let uninstallLocks: (() => void) | undefined;
  let settings: RelaySettingsV1;
  let vaultId: string;

  beforeEach(async () => {
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    cancelScheduledOutboxRetry();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    previousLocalStorage = globalThis.localStorage;
    globalThis.localStorage = mockLocalStorage();

    const installed = installFifoWebLocks();
    uninstallLocks = installed.uninstall;

    userId = `local-guest:flush-conc-${randomUUID()}`;
    outbox = createTestSyncOutboxStorage(indexedDB, `outbox-flush-conc-${randomUUID()}`);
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
    expect(vaultId).toBeTruthy();
  });

  afterEach(() => {
    relay.stop();
    cancelScheduledOutboxRetry();
    resetSyncCoordinatorForTests();
    resetRelaySyncRuntimeForTests();
    uninstallLocks?.();
    uninstallLocks = undefined;
    if (previousLocalStorage) {
      globalThis.localStorage = previousLocalStorage;
    }
  });

  test("concurrent flush + onRevisionCommitted publish each revision exactly once", async () => {
    const commitRevisionIds: string[] = [];
    const flushRevisionIds: string[] = [];

    // Revisions published via onRevisionCommittedForSync (enqueue + immediate flush).
    for (let i = 0; i < 3; i++) {
      const path = `conc/commit-${i}.md`;
      await storage.write(userId, path, `commit body ${i}`);
      const head = await storage.getNoteHead(userId, path);
      expect(head?.currentRevisionId).toBeTruthy();
      commitRevisionIds.push(head!.currentRevisionId!);
    }

    // Revisions only enqueued — concurrent flushRelayOutboxNow must publish them.
    for (let i = 0; i < 3; i++) {
      const path = `conc/flush-${i}.md`;
      await storage.write(userId, path, `flush body ${i}`);
      const head = await storage.getNoteHead(userId, path);
      expect(head?.currentRevisionId).toBeTruthy();
      flushRevisionIds.push(head!.currentRevisionId!);
      await outbox.enqueue({
        userId,
        revisionId: head!.currentRevisionId!,
        vaultId,
        status: "pending",
        attemptCount: 0,
        nextAttemptAt: Date.now(),
        relayAcks: { [relay.url]: "pending" },
      });
    }

    const allRevisionIds = [...commitRevisionIds, ...flushRevisionIds];

    const commitJobs = await Promise.all(
      commitRevisionIds.map(async (revisionId) => {
        const revision = (await storage.getRevision(userId, revisionId)) as NoteRevision;
        return () =>
          onRevisionCommittedForSync({
            userId,
            revision,
            signer,
            settings,
            storage,
            outbox,
          });
      }),
    );

    const flushJobs = [1, 2, 3].map(
      () => () =>
        flushRelayOutboxNow({
          userId,
          signer,
          settings,
          storage,
          outbox,
        }),
    );

    // Mix several of each concurrently (3 commits + 3 flushes).
    await Promise.all([...commitJobs, ...flushJobs].map((job) => job()));

    const byRevision = countEventsByRevision(relay.events);
    expect(relay.events.length).toBe(allRevisionIds.length);
    for (const revisionId of allRevisionIds) {
      expect(byRevision.get(revisionId)).toBe(1);
    }

    const rows = await Promise.all(
      allRevisionIds.map((revisionId) => outbox.getEntry(userId, revisionId)),
    );
    for (const row of rows) {
      expect(row?.status).toBe("published");
    }
    expect(rows.some((row) => row?.status === "publishing")).toBe(false);
  });

  test("abandoned publishing row under lock is recovered and published exactly once", async () => {
    const path = "conc/abandoned.md";
    await storage.write(userId, path, "abandoned body");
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
    expect(stuck).not.toBeNull();
    // Still inside the 2-minute lease — lease recovery alone would skip this.
    // Only recoverAbandonedPublishingRows (under the flush lock) makes it due.
    await outbox.updateEntry({
      ...stuck!,
      updatedAt: now - 1_000,
    });

    // flushRelayOutboxNow uses listDueEntries — without abandoned recovery the
    // in-lease publishing row is invisible. Do not call onRevisionCommittedForSync
    // here: that path flushes the revision directly and would mask missing recovery.
    await Promise.all([
      flushRelayOutboxNow({ userId, signer, settings, storage, outbox }),
      flushRelayOutboxNow({ userId, signer, settings, storage, outbox }),
      flushRelayOutboxNow({ userId, signer, settings, storage, outbox }),
    ]);

    const byRevision = countEventsByRevision(relay.events);
    expect(byRevision.get(revisionId)).toBe(1);
    const row = await outbox.getEntry(userId, revisionId);
    expect(row?.status).toBe("published");
    expect(row?.status).not.toBe("publishing");
  });
});
