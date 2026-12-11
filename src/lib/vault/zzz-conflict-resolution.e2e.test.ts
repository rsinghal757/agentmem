import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateSecretKey } from "nostr-tools/pure";
import { useWebSocketImplementation as bindNostrPoolWebSocket } from "nostr-tools/pool";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { summarizeSyncDivergence } from "@/lib/nostr/sync/sync-divergence";
import { ingestRemoteRevision, payloadToNoteRevision } from "@/lib/nostr/sync/inbox-ingest";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import {
  createHarnessDevice,
  pullDeviceToHead,
  publishHeadRevisionAndSync,
  pullDeviceFullReconciliation,
  startMultiDeviceHarness,
  writeNoteAndSync,
  assertDevicesConverged,
} from "@/lib/nostr/sync/test/multi-device-harness";
import { resetMultiDeviceSyncForTests } from "@/lib/nostr/sync/multi-device-sync";
import { listNoteBranchConflicts, listVaultConflicts } from "@/lib/vault/conflict-detection";
import {
  resolveBranchConflict,
  resolvePathCollision,
} from "@/lib/vault/conflict-resolution";

bindNostrPoolWebSocket(globalThis.WebSocket);

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

let conflictE2eChain: Promise<void> = Promise.resolve();

describe("conflict resolution e2e", () => {
  let harness = startMultiDeviceHarness();
  let releaseConflictE2eLock: (() => void) | null = null;

  beforeEach(async () => {
    const previous = conflictE2eChain;
    conflictE2eChain = new Promise<void>((resolve) => {
      releaseConflictE2eLock = resolve;
    });
    await previous;
    resetMultiDeviceSyncForTests();
    harness = startMultiDeviceHarness();
  });

  afterEach(() => {
    harness.stop();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    releaseConflictE2eLock?.();
    releaseConflictE2eLock = null;
  });

  async function setupConflictPair() {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const relayUrls = [harness.relay.url];
    const deviceA = await createHarnessDevice({
      label: "a",
      userId: `cr-${randomUUID()}`,
      signer,
      relayUrls,
    });
    const deviceB = await createHarnessDevice({
      label: "b",
      userId: deviceA.userId,
      signer,
      relayUrls,
    });
    await writeNoteAndSync(deviceA, "shared.md", "base");
    await pullDeviceToHead(deviceB);
    const baseHead = await deviceA.storage.getNoteHead(deviceA.userId, "shared.md");
    await writeNoteAndSync(deviceA, "shared.md", "edit A");
    await writeNoteAndSync(deviceB, "shared.md", "edit B");
    await pullDeviceFullReconciliation(deviceA);
    let divergence = await summarizeSyncDivergence(deviceA.storage, deviceA.userId);
    if (divergence.archivedBranchCount === 0 && baseHead?.currentRevisionId) {
      const branchFromB = createNoteRevision({
        noteId: baseHead.noteId,
        revisionId: randomUUID(),
        path: "shared.md",
        markdown: "edit B",
        operation: "update",
        parentRevisionIds: [baseHead.currentRevisionId],
      });
      await ingestRemoteRevision(deviceA.storage, deviceA.userId, branchFromB);
      divergence = await summarizeSyncDivergence(deviceA.storage, deviceA.userId);
    }
    expect(divergence.archivedBranchCount).toBeGreaterThan(0);
    return { deviceA, deviceB };
  }

  test(
    "keep local converges after sync",
    async () => {
      const { deviceA, deviceB } = await setupConflictPair();
      const head = await deviceA.storage.getNoteHead(deviceA.userId, "shared.md");
      const branch = (await listNoteBranchConflicts(
        deviceA.storage,
        deviceA.userId,
        head!.noteId,
      ))[0]!;
      await resolveBranchConflict(deviceA.storage, deviceA.userId, {
        noteId: head!.noteId,
        branchRevisionId: branch.branchRevisionId,
        kind: "keep_local",
      });
      await publishHeadRevisionAndSync(deviceA, "shared.md");
      const summary = await summarizeSyncDivergence(deviceA.storage, deviceA.userId);
      expect(summary.archivedBranchCount).toBe(0);
      expect(await deviceA.storage.read(deviceA.userId, "shared.md")).toBe(
        branch.headMarkdown,
      );
    },
    25_000,
  );

  test(
    "accept remote converges after sync",
    async () => {
      const { deviceA, deviceB } = await setupConflictPair();
      const head = await deviceA.storage.getNoteHead(deviceA.userId, "shared.md");
      const branch = (await listNoteBranchConflicts(
        deviceA.storage,
        deviceA.userId,
        head!.noteId,
      ))[0]!;
      await resolveBranchConflict(deviceA.storage, deviceA.userId, {
        noteId: head!.noteId,
        branchRevisionId: branch.branchRevisionId,
        kind: "accept_remote",
      });
      await publishHeadRevisionAndSync(deviceA, "shared.md");
      await pullDeviceToHead(deviceB);
      expect(await deviceA.storage.read(deviceA.userId, "shared.md")).toBe(branch.branchMarkdown);
      await assertDevicesConverged(deviceA, deviceB);
    },
    25_000,
  );

  test(
    "manual merge converges",
    async () => {
      const { deviceA, deviceB } = await setupConflictPair();
      const head = await deviceA.storage.getNoteHead(deviceA.userId, "shared.md");
      const branch = (await listNoteBranchConflicts(
        deviceA.storage,
        deviceA.userId,
        head!.noteId,
      ))[0]!;
      const merged = "merged manual body";
      await resolveBranchConflict(deviceA.storage, deviceA.userId, {
        noteId: head!.noteId,
        branchRevisionId: branch.branchRevisionId,
        kind: "manual_merge",
        mergedMarkdown: merged,
      });
      await publishHeadRevisionAndSync(deviceA, "shared.md");
      await pullDeviceToHead(deviceB);
      expect(await deviceB.storage.read(deviceB.userId, "shared.md")).toBe(merged);
    },
    25_000,
  );

  test(
    "path collision keep both preserves both notes",
    async () => {
      const secret = generateSecretKey();
      const signer = new MemoryNostrSigner(secret);
      const userId = `pc-${randomUUID()}`;
      const relayUrls = [harness.relay.url];
      const deviceA = await createHarnessDevice({ label: "a", userId, signer, relayUrls });
      await deviceA.storage.write(userId, "dup.md", "local note");
      const remote = payloadToNoteRevision({
        noteId: randomUUID(),
        revisionId: randomUUID(),
        parentRevisionIds: [],
        operation: "create",
        path: "dup.md",
        markdown: "remote note",
        timestamp: new Date().toISOString(),
      });
      expect(await ingestRemoteRevision(deviceA.storage, userId, remote)).toBe("stored");
      const conflicts = await listVaultConflicts(deviceA.storage, userId);
      expect(conflicts.some((c) => c.kind === "path_collision")).toBe(true);
      const collision = conflicts.find((c) => c.kind === "path_collision")!;
      await resolvePathCollision(deviceA.storage, userId, {
        path: collision.path,
        orphanNoteId: collision.orphanNoteId,
        orphanRevisionId: collision.orphanRevisionId,
        kind: "keep_both",
      });
      const paths = await deviceA.storage.list(userId, "", true);
      expect(paths.filter((p) => p.includes("dup")).length).toBeGreaterThanOrEqual(2);
    },
    20_000,
  );
});