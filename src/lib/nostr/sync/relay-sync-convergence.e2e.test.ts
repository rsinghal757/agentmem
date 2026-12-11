import { beforeEach, describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";
import { readWrappedVaultKey } from "@/lib/crypto/vault-key-storage";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { ingestRevisionBatch } from "./inbox-batch";
import {
  backfillRelayOutboxAncestors,
  enqueueMissingAncestorsForNote,
} from "./ancestor-outbox-backfill";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { resetSyncCoordinatorForTests, resolveVaultIdForSync } from "./sync-coordinator";

const userA = "vault-a-user";
const userB = "vault-b-user";

async function unlockEncryptedStorage() {
  const map = new Map<string, string>();
  const driver = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
  const innerA = new InMemoryVaultStorage();
  const innerB = new InMemoryVaultStorage();
  const session = new VaultKeySession(driver);
  resetVaultKeySessionForTests(session);
  await session.enableEncryption({ passphrase: "sync-test-passphrase-abc", acknowledgedLockout: true });
  const access = buildVaultCryptoAccess(session);
  const record = readWrappedVaultKey(driver);
  return {
    vaultA: new EncryptedVaultStorage(innerA, access),
    vaultB: new EncryptedVaultStorage(innerB, access),
    innerB,
    vaultId: record!.vaultId,
    driver,
  };
}

describe("relay sync convergence (encrypted)", () => {
  beforeEach(() => {
    resetSyncCoordinatorForTests();
  });

  test("vault A backfills ancestors then vault B converges on out-of-order batch", async () => {
    const { vaultA, vaultB, innerB, vaultId, driver } = await unlockEncryptedStorage();
    Object.defineProperty(globalThis, "localStorage", { value: driver, configurable: true });

    await vaultA.write(userA, "seed.md", "hello");
    const headBefore = await vaultA.getNoteHead(userA, "seed.md");
    const noteId = headBefore!.noteId;

    await vaultA.write(userA, "seed.md", "hello v2");
    const headV2 = await vaultA.getNoteHead(userA, "seed.md");
    const updateRev = await vaultA.getRevision(userA, headV2!.currentRevisionId!);

    await vaultA.moveNote(userA, "seed.md", "moved.md");
    const headMove = await vaultA.getNoteHead(userA, "moved.md");
    const moveRev = await vaultA.getRevision(userA, headMove!.currentRevisionId!);

    await vaultA.delete(userA, "moved.md");
    const deleteRevisions = await vaultA.listRevisions(userA, headMove!.noteId);
    const deleteRev = deleteRevisions.find((rev) => rev.operation === "delete");
    expect(deleteRev).toBeDefined();

    const outbox = createTestSyncOutboxStorage(indexedDB, `e2e-outbox-${randomUUID()}`);
    const relayUrls = ["ws://e2e"];
    const enqueued = await backfillRelayOutboxAncestors({
      userId: userA,
      storage: vaultA,
      outbox,
      vaultId: resolveVaultIdForSync(driver)!,
      relayUrls,
    });
    expect(enqueued).toBeGreaterThan(0);
    const again = await enqueueMissingAncestorsForNote({
      userId: userA,
      noteId: headMove!.noteId,
      storage: vaultA,
      outbox,
      vaultId,
      relayUrls,
    });
    expect(again).toBe(0);

    const allRevs = await vaultA.listRevisions(userA, noteId);
    const createRev = allRevs.find((rev) => rev.operation === "create");
    expect(createRev).toBeDefined();
    const batch = [createRev!, updateRev!, moveRev!, deleteRev!].filter(Boolean);
    const shuffled = [...batch].sort((a, b) => b.revisionId.localeCompare(a.revisionId));
    const counts = await ingestRevisionBatch(vaultB, userB, shuffled);
    expect(counts.applied).toBeGreaterThan(0);

    const tombstoneRaw = await innerB.getRevision(userB, deleteRev!.revisionId);
    expect(tombstoneRaw).not.toBeNull();
    expect(isEncryptedNoteEnvelope(tombstoneRaw!.markdown)).toBe(true);
    expect(await vaultB.getNoteHead(userB, "moved.md")).toBeNull();
    expect(await vaultB.exists(userB, "seed.md")).toBe(false);
  });
});