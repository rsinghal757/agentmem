/**
 * REPRO / regression: scheduleRelaySyncAfterRevision must read account-scoped
 * relay settings (`::user:<id>`). Unscoped localStorage always looks like
 * syncEnabled:false after #80, so local edits never enqueue to the outbox.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { indexedDB } from "fake-indexeddb";
import { generateSecretKey } from "nostr-tools/pure";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { setNostrSigner } from "@/lib/nostr/signer";
import {
  writeLocalRelaySettings,
  readLocalRelaySettings,
} from "@/lib/nostr/relay/relay-settings";
import {
  onRevisionCommittedForSync,
  readClientRelaySettings,
  resetSyncCoordinatorForTests,
} from "@/lib/nostr/sync/sync-coordinator";
import { createTestSyncOutboxStorage } from "@/lib/nostr/sync/outbox-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import {
  enqueueRevisionForRelaySync,
  scheduleRelaySyncAfterRevision,
} from "./relay-sync-hook";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("relay-sync-hook scoped settings (#80 follow-up)", () => {
  const userId = "relay-hook-user";
  let ls: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    resetSyncCoordinatorForTests();
    await resetAccountScopeForTests();
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    resetVaultKeySessionForTests(null);
    setNostrSigner(null);
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    setClientVaultStorage(storage);
    await bindAccountScope({ userId });
  });

  afterEach(async () => {
    setClientVaultStorage(null);
    setNostrSigner(null);
    resetVaultKeySessionForTests(null);
    resetSyncCoordinatorForTests();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("REPRO: unscoped localStorage read misses scoped syncEnabled settings", () => {
    writeLocalRelaySettings(getAccountScopedStorageDriver(userId)!, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:7777"],
    });

    const scoped = readLocalRelaySettings(getAccountScopedStorageDriver(userId)!);
    expect(scoped.syncEnabled).toBe(true);
    expect(scoped.relayUrls).toEqual(["ws://127.0.0.1:7777"]);

    // Pre-fix hook path: raw localStorage never sees ::user:<id> writes.
    const unscoped = readClientRelaySettings(globalThis.localStorage);
    expect(unscoped.syncEnabled).toBe(false);
    expect(unscoped.relayUrls).toEqual([]);
  });

  test("regression: scoped settings make onRevisionCommittedForSync enqueue to outbox", async () => {
    writeLocalRelaySettings(getAccountScopedStorageDriver(userId)!, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:7777"],
    });
    const signer = new MemoryNostrSigner(generateSecretKey());
    setNostrSigner(signer, userId);

    const storage = createTestIndexedDbVaultStorage(indexedDB);
    setClientVaultStorage(storage);
    await storage.write(userId, "note.md", "hello relay");
    const head = await storage.getNoteHead(userId, "note.md");
    const revision = (await storage.getRevision(userId, head!.currentRevisionId!))!;

    const outbox = createTestSyncOutboxStorage(
      indexedDB,
      `relay-hook-outbox-${randomUUID()}`,
    );

    await onRevisionCommittedForSync({
      userId,
      revision,
      signer,
      settings: readLocalRelaySettings(getAccountScopedStorageDriver(userId)!),
      outbox,
      storage,
    });

    const rows = await outbox.listAllEntriesForUser(userId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.revisionId === revision.revisionId)).toBe(true);
  });

  test("regression: enqueueRevisionForRelaySync uses scoped settings (not raw localStorage)", async () => {
    writeLocalRelaySettings(getAccountScopedStorageDriver(userId)!, {
      version: 1,
      syncEnabled: true,
      relayUrls: ["ws://127.0.0.1:7777"],
    });
    const signer = new MemoryNostrSigner(generateSecretKey());
    setNostrSigner(signer, userId);

    const storage = createTestIndexedDbVaultStorage(indexedDB);
    setClientVaultStorage(storage);
    await storage.write(userId, "enqueue.md", "body");
    const head = await storage.getNoteHead(userId, "enqueue.md");
    const revision = (await storage.getRevision(userId, head!.currentRevisionId!))!;

    const outbox = createTestSyncOutboxStorage(
      indexedDB,
      `relay-hook-enqueue-${randomUUID()}`,
    );

    await enqueueRevisionForRelaySync(userId, revision, { outbox });

    const rows = await outbox.listAllEntriesForUser(userId);
    expect(rows.some((row) => row.revisionId === revision.revisionId)).toBe(true);

    // Fire-and-forget wrapper stays callable.
    scheduleRelaySyncAfterRevision(userId, revision, { outbox });
  });
});
