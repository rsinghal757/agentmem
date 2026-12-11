import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { readWrappedVaultKey } from "@/lib/crypto/vault-key-storage";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { summarizeSyncDivergence } from "./sync-divergence";
import { createTestSyncCursorStorage } from "./sync-cursor-storage";
import {
  activateDeviceDriver,
  assertDevicesConverged,
  createHarnessDevice,
  memoryDriver,
  pullDeviceFullReconciliation,
  pullDeviceToHead,
  startMultiDeviceHarness,
  writeNoteAndSync,
} from "./test/multi-device-harness";
import { setSyncFullReconcileIntervalForTests } from "./sync-cursor-types";
import { resetMultiDeviceSyncForTests } from "./multi-device-sync";
import { flushOutboxEntry } from "./outbox-engine";
import { createSimplePoolPublisher } from "./relay-publisher";
import { onRevisionCommittedForSync } from "./sync-coordinator";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";

bindNostrPoolWebSocket(globalThis.WebSocket);

describe("multi-device sync e2e harness", () => {
  let harness = startMultiDeviceHarness();
  const previousLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    resetMultiDeviceSyncForTests();
    harness = startMultiDeviceHarness();
  });

  afterEach(() => {
    setSyncFullReconcileIntervalForTests(null);
    harness.stop();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    if (previousLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", {
        value: previousLocalStorage,
        configurable: true,
      });
    }
  });

  test(
    "device A edits then device B cold-starts and converges",
    async () => {
    const secret = generateSecretKey();
    const signerA = new MemoryNostrSigner(secret);
    const signerB = new MemoryNostrSigner(secret);
  const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "a",
      userId: "user-md",
      signer: signerA,
      relayUrls,
    });
    const deviceB = await createHarnessDevice({
      label: "b",
      userId: "user-md",
      signer: signerB,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "notes/a.md", "hello from A");
    await writeNoteAndSync(deviceA, "notes/a.md", "updated on A");
    await pullDeviceToHead(deviceB);
    await assertDevicesConverged(deviceA, deviceB);
  },
    20_000,
  );

  test(
    "bidirectional edits on different notes converge",
    async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "a",
      userId: "bi-user",
      signer,
      relayUrls,
    });
    const deviceB = await createHarnessDevice({
      label: "b",
      userId: "bi-user",
      signer,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "a.md", "from a");
    await pullDeviceToHead(deviceB);
    await writeNoteAndSync(deviceB, "b.md", "from b");
    await pullDeviceToHead(deviceA);
    await pullDeviceToHead(deviceB);
    await assertDevicesConverged(deviceA, deviceB);
  },
    20_000,
  );

  test(
    "concurrent path divergence archives a branch without losing both copies",
    async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "a",
      userId: "conflict-user",
      signer,
      relayUrls,
    });
    const deviceB = await createHarnessDevice({
      label: "b",
      userId: "conflict-user",
      signer,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "shared.md", "base");
    await pullDeviceToHead(deviceB);
    await writeNoteAndSync(deviceA, "shared.md", "edit A");
    await writeNoteAndSync(deviceB, "shared.md", "edit B");
    await pullDeviceToHead(deviceA);

    const summary = await summarizeSyncDivergence(deviceA.storage, deviceA.userId);
    expect(summary.archivedBranchCount).toBeGreaterThan(0);
    expect(await deviceA.storage.read(deviceA.userId, "shared.md")).toBeTruthy();
    expect(await deviceB.storage.read(deviceB.userId, "shared.md")).toBeTruthy();
  },
    20_000,
  );

  test(
    "encrypted vaults converge without plaintext on relay",
    async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const sharedDriver = memoryDriver();
    const setupSession = new VaultKeySession(sharedDriver);
    resetVaultKeySessionForTests(setupSession);
    await setupSession.enableEncryption({
      passphrase: "multi-device-passphrase-xyz",
      acknowledgedLockout: true,
    });
    expect(readWrappedVaultKey(sharedDriver)).not.toBeNull();
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "enc-a",
      userId: "enc-user",
      signer,
      relayUrls,
      driver: sharedDriver,
    });
    const deviceB = await createHarnessDevice({
      label: "enc-b",
      userId: "enc-user",
      signer,
      relayUrls,
      driver: sharedDriver,
    });
    activateDeviceDriver(deviceA);
    const cryptoAccess = buildVaultCryptoAccess(setupSession);
    deviceA.storage = new EncryptedVaultStorage(deviceA.inner, cryptoAccess);
    deviceB.storage = new EncryptedVaultStorage(deviceB.inner, cryptoAccess);

    await writeNoteAndSync(deviceA, "secret.md", "encrypted body");
    const wire = JSON.stringify(harness.relay.events);
    expect(wire.includes("encrypted body")).toBe(false);

    await pullDeviceToHead(deviceB);
    expect(await deviceB.storage.read(deviceB.userId, "secret.md")).toBe("encrypted body");
  },
    20_000,
  );

  test(
    "incremental cursor pull is idempotent then catches new revisions",
    async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "cursor-a",
      userId: "cursor-user",
      signer,
      relayUrls,
    });
    const deviceB = await createHarnessDevice({
      label: "cursor-b",
      userId: "cursor-user",
      signer,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "skew.md", "v1");
    await pullDeviceToHead(deviceB);
    await pullDeviceToHead(deviceB);
    const cursor = await deviceB.cursors.getCursor(
      deviceB.userId,
      deviceB.vaultId,
      relayUrls[0]!,
    );
    expect(cursor?.hydrated).toBe(true);
    await writeNoteAndSync(deviceA, "skew.md", "v2");
    await pullDeviceToHead(deviceB);
    expect(await deviceB.storage.read(deviceB.userId, "skew.md")).toBe("v2");
  },
    20_000,
  );

  test(
    "partial relay failure recovers when second relay catches up",
    async () => {
    const multi = startMultiDeviceHarness({ secondRelay: true });
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const relayUrls = multi.relayUrls();
      const deviceA = await createHarnessDevice({
        label: "ra",
        userId: "partial-user",
        signer,
        relayUrls: [relayUrls[0]!],
      });
      const deviceB = await createHarnessDevice({
        label: "rb",
        userId: "partial-user",
        signer,
        relayUrls,
      });
      await writeNoteAndSync(deviceA, "failover.md", "only relay A");
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "failover.md")).toBe("only relay A");

      await writeNoteAndSync(deviceA, "failover.md", "relay A again");
      const head = await deviceA.storage.getNoteHead(deviceA.userId, "failover.md");
      const revision = await deviceA.storage.getRevision(
        deviceA.userId,
        head!.currentRevisionId!,
      );
      const publisher = createSimplePoolPublisher({
        relayUrls: [relayUrls[1]!],
        signer,
      });
      try {
        await flushOutboxEntry({
          outbox: deviceA.outbox,
          publisher,
          signer,
          authorPubkeyHex: await signer.getPublicKey(),
          settings: { version: 1, syncEnabled: true, relayUrls: [relayUrls[1]!] },
          userId: deviceA.userId,
          revision: revision!,
          vaultId: deviceA.vaultId,
        });
      } finally {
        publisher.destroy();
      }
      deviceB.settings = { version: 1, syncEnabled: true, relayUrls };
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "failover.md")).toBe("relay A again");
    } finally {
      multi.stop();
    }
  },
    20_000,
  );

  test(
    "NIP-42 authenticated relay round-trip",
    async () => {
    const authHarness = startMultiDeviceHarness({ requireAuth: true });
    try {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const relayUrls = authHarness.relayUrls();
      const deviceA = await createHarnessDevice({
        label: "auth-a",
        userId: "auth-user",
        signer,
        relayUrls,
      });
      const deviceB = await createHarnessDevice({
        label: "auth-b",
        userId: "auth-user",
        signer,
        relayUrls,
      });
      await writeNoteAndSync(deviceA, "auth-note.md", "nip42");
      await pullDeviceToHead(deviceB);
      await assertDevicesConverged(deviceA, deviceB);
    } finally {
      authHarness.stop();
    }
  },
    20_000,
  );

  test(
    "full reconciliation recovers revisions published outside cursor overlap",
    async () => {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const relayUrls = [harness.relay.url];
      const deviceA = await createHarnessDevice({
        label: "full-a",
        userId: "full-user",
        signer,
        relayUrls,
      });
      const deviceB = await createHarnessDevice({
        label: "full-b",
        userId: "full-user",
        signer,
        relayUrls,
      });
      await writeNoteAndSync(deviceA, "delayed.md", "base");
      await pullDeviceToHead(deviceB);
      const relayUrl = relayUrls[0]!;
      await deviceB.cursors.upsertCursor({
        userId: deviceB.userId,
        vaultId: deviceB.vaultId,
        relayUrl,
        lastSeenCreatedAt: 2_000_000_000,
        hydrated: true,
      });
      await deviceB.cursors.setReconcileMeta({
        userId: deviceB.userId,
        vaultId: deviceB.vaultId,
        lastFullReconciliationAt: Date.now(),
      });
      await writeNoteAndSync(deviceA, "delayed.md", "delayed edit");
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "delayed.md")).toBe("base");
      await pullDeviceFullReconciliation(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "delayed.md")).toBe("delayed edit");
    },
    20_000,
  );

  test(
    "overdue periodic full reconciliation recovers outside overlap",
    async () => {
      setSyncFullReconcileIntervalForTests(1);
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const relayUrls = [harness.relay.url];
      const deviceA = await createHarnessDevice({
        label: "periodic-a",
        userId: "periodic-user",
        signer,
        relayUrls,
      });
      const deviceB = await createHarnessDevice({
        label: "periodic-b",
        userId: "periodic-user",
        signer,
        relayUrls,
      });
      await writeNoteAndSync(deviceA, "periodic.md", "base");
      await pullDeviceToHead(deviceB);
      const relayUrl = relayUrls[0]!;
      await deviceB.cursors.upsertCursor({
        userId: deviceB.userId,
        vaultId: deviceB.vaultId,
        relayUrl,
        lastSeenCreatedAt: 2_000_000_000,
        hydrated: true,
      });
      await deviceB.cursors.setReconcileMeta({
        userId: deviceB.userId,
        vaultId: deviceB.vaultId,
        lastFullReconciliationAt: 0,
      });
      await writeNoteAndSync(deviceA, "periodic.md", "periodic delayed");
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "periodic.md")).toBe("periodic delayed");
    },
    20_000,
  );

  test("reload persists cursors (no full replay required)", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "persist-a",
      userId: "persist-user",
      signer,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "persist.md", "once");
    const reloadedCursors = createTestSyncCursorStorage(indexedDB, deviceA.dbName);
    const cursorBefore = await deviceA.cursors.getCursor(
      deviceA.userId,
      deviceA.vaultId,
      relayUrls[0]!,
    );
    const cursorReloaded = await reloadedCursors.getCursor(
      deviceA.userId,
      deviceA.vaultId,
      relayUrls[0]!,
    );
    expect(cursorBefore?.hydrated).toBe(true);
    expect(cursorReloaded?.lastSeenCreatedAt).toBe(cursorBefore?.lastSeenCreatedAt);
  });
});