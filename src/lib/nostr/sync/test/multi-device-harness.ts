import { expect } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import type { NostrSigner } from "@/types/nostr-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { MockNostrRelay } from "@/lib/nostr/test/mock-relay";
import { createTestSyncOutboxStorage } from "../outbox-storage";
import { createTestSyncCursorStorage } from "../sync-cursor-storage";
import { runRelaySyncCycle, resetMultiDeviceSyncForTests } from "../multi-device-sync";
import {
  onRevisionCommittedForSync,
  reconcileSyncVaultIdentity,
  resetSyncCoordinatorForTests,
} from "../sync-coordinator";
import { normalizeVaultPath } from "@/lib/vault/paths";

export type TestVaultDriver = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export type MultiDeviceHarnessDevice = {
  label: string;
  userId: string;
  dbName: string;
  signer: NostrSigner;
  storage: RevisionCapableVaultStorage;
  inner: IndexedDbVaultStorage;
  outbox: ReturnType<typeof createTestSyncOutboxStorage>;
  cursors: ReturnType<typeof createTestSyncCursorStorage>;
  driver: TestVaultDriver;
  vaultId: string;
  settings: RelaySettingsV1;
};

export type MultiDeviceHarness = {
  relay: MockNostrRelay;
  relayB?: MockNostrRelay;
  relayAuth?: MockNostrRelay;
  devices: MultiDeviceHarnessDevice[];
  relayUrls: () => string[];
  stop: () => void;
};

export function memoryDriver(): TestVaultDriver {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

export async function createHarnessDevice(input: {
  label: string;
  userId: string;
  signer: NostrSigner;
  relayUrls: string[];
  driver?: TestVaultDriver;
}): Promise<MultiDeviceHarnessDevice> {
  const driver = input.driver ?? memoryDriver();
  const dbName = `md-device-${input.label}-${randomUUID()}`;
  const inner = new IndexedDbVaultStorage(indexedDB, dbName);
  const storage = inner;
  const outbox = createTestSyncOutboxStorage(indexedDB, dbName);
  const cursors = createTestSyncCursorStorage(indexedDB, dbName);
  const vaultId = (await reconcileSyncVaultIdentity({
    userId: input.userId,
    outbox,
    signer: input.signer,
    driver,
  }))!;
  const settings: RelaySettingsV1 = {
    version: 1,
    syncEnabled: true,
    relayUrls: [...input.relayUrls],
  };
  return {
    label: input.label,
    userId: input.userId,
    dbName,
    signer: input.signer,
    storage,
    inner,
    outbox,
    cursors,
    driver,
    vaultId,
    settings,
  };
}

let deviceDriverActivationChain: Promise<void> = Promise.resolve();

export function activateDeviceDriver(device: MultiDeviceHarnessDevice): void {
  Object.defineProperty(globalThis, "localStorage", {
    value: device.driver,
    configurable: true,
  });
}

/** Serialize global `localStorage` driver swaps so parallel e2e tests do not cross-pollute vault ids. */
export async function withIsolatedDeviceDriver<T>(
  device: MultiDeviceHarnessDevice,
  run: () => Promise<T>,
): Promise<T> {
  const previous = deviceDriverActivationChain;
  let release: () => void = () => undefined;
  deviceDriverActivationChain = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  activateDeviceDriver(device);
  try {
    return await run();
  } finally {
    release();
  }
}

export function startMultiDeviceHarness(options?: {
  requireAuth?: boolean;
  secondRelay?: boolean;
}): MultiDeviceHarness {
  // Advertise NIP-11 max_limit so ordinary single-event / distinct-timestamp
  // pulls can prove headroom (verified_complete). Silent-cap ambiguity tests
  // that need unknown limits set nip11MaxLimit: null explicitly.
  const relay = new MockNostrRelay({ nip11MaxLimit: 500 });
  relay.start();
  const relayB = options?.secondRelay
    ? new MockNostrRelay({ nip11MaxLimit: 500 })
    : undefined;
  relayB?.start();
  const relayAuth = options?.requireAuth
    ? new MockNostrRelay({ requireAuth: true, nip11MaxLimit: 500 })
    : undefined;
  relayAuth?.start();

  return {
    relay,
    relayB,
    relayAuth,
    devices: [],
    relayUrls: () =>
      [relay.url, relayB?.url, relayAuth?.url].filter((url): url is string => Boolean(url)),
    stop: () => {
      relay.stop();
      relayB?.stop();
      relayAuth?.stop();
      resetSyncCoordinatorForTests();
      resetMultiDeviceSyncForTests();
    },
  };
}

async function runDeviceSyncCycle(device: MultiDeviceHarnessDevice): Promise<void> {
  await runRelaySyncCycle({
    userId: device.userId,
    signer: device.signer,
    settings: device.settings,
    storage: device.storage,
    cursors: device.cursors,
    outbox: device.outbox,
  });
}

export async function writeNoteAndSync(
  device: MultiDeviceHarnessDevice,
  path: string,
  markdown: string,
): Promise<void> {
  await withIsolatedDeviceDriver(device, async () => {
    await device.storage.write(device.userId, normalizeVaultPath(path), markdown);
    const head = await device.storage.getNoteHead(device.userId, path);
    const rev = head?.currentRevisionId
      ? await device.storage.getRevision(device.userId, head.currentRevisionId)
      : null;
    if (!rev) return;
    await onRevisionCommittedForSync({
      userId: device.userId,
      revision: rev,
      signer: device.signer,
      settings: device.settings,
      outbox: device.outbox,
      storage: device.storage,
      factory: indexedDB,
    });
    await runDeviceSyncCycle(device);
  });
}

export async function publishHeadRevisionAndSync(
  device: MultiDeviceHarnessDevice,
  path: string,
): Promise<void> {
  await withIsolatedDeviceDriver(device, async () => {
    const head = await device.storage.getNoteHead(device.userId, path);
    const rev = head?.currentRevisionId
      ? await device.storage.getRevision(device.userId, head.currentRevisionId)
      : null;
    if (!rev) return;
    await onRevisionCommittedForSync({
      userId: device.userId,
      revision: rev,
      signer: device.signer,
      settings: device.settings,
      outbox: device.outbox,
      storage: device.storage,
      factory: indexedDB,
    });
    await runDeviceSyncCycle(device);
  });
}

export async function pullDeviceToHead(device: MultiDeviceHarnessDevice): Promise<void> {
  await withIsolatedDeviceDriver(device, async () => {
    await runDeviceSyncCycle(device);
  });
}

export async function pullDeviceFullReconciliation(
  device: MultiDeviceHarnessDevice,
): Promise<void> {
  await withIsolatedDeviceDriver(device, async () => {
    await runRelaySyncCycle({
      userId: device.userId,
      signer: device.signer,
      settings: device.settings,
      storage: device.storage,
      cursors: device.cursors,
      outbox: device.outbox,
      forceFullHistory: true,
    });
  });
}

export async function assertDevicesConverged(
  a: MultiDeviceHarnessDevice,
  b: MultiDeviceHarnessDevice,
): Promise<void> {
  const headsA = await a.inner.listNoteHeads(a.userId);
  const headsB = await b.inner.listNoteHeads(b.userId);
  const pathsA = new Set(headsA.map((h) => h.path));
  const pathsB = new Set(headsB.map((h) => h.path));
  expect(pathsA).toEqual(pathsB);
  for (const head of headsA) {
    const other = headsB.find((row) => row.path === head.path);
    expect(other).toBeDefined();
    expect(other!.noteId).toBe(head.noteId);
    expect(await a.storage.read(a.userId, head.path)).toBe(
      await b.storage.read(b.userId, head.path),
    );
    const headByIdA = await a.storage.getNoteHeadById(a.userId, head.noteId);
    const headByIdB = await b.storage.getNoteHeadById(b.userId, head.noteId);
    expect(headByIdA?.currentRevisionId).toBe(headByIdB?.currentRevisionId);
  }
}