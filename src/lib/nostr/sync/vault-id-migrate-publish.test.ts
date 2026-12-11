import { afterEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { deriveSyncVaultIdFromPubkey } from "@/lib/nostr/relay/local-vault-id";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import { ingestRevisionBatch } from "./inbox-batch";
import {
  resetVaultKeySessionForTests,
  VaultKeySession,
} from "@/lib/crypto/vault-session";
import {
  VAULT_ENCRYPTION_ENABLED_KEY,
  WRAPPED_VAULT_KEY_STORAGE_KEY,
} from "@/lib/crypto/constants";

describe("vault id migration publication invalidation", () => {
  const previousLocalStorage = globalThis.localStorage;

  afterEach(() => {
    resetSyncCoordinatorForTests();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    Object.defineProperty(globalThis, "localStorage", {
      value: previousLocalStorage,
      configurable: true,
    });
  });

  test("legacy id rekey resets published rows; receiver converges on signer tag after new edit", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const signerVaultId = await deriveSyncVaultIdFromPubkey(getPublicKey(secret));
    const driver = new Map<string, string>([["0xmem.offline.vaultId", "legacy-random-id"]]);
    const ls = {
      getItem: (key: string) => driver.get(key) ?? null,
      setItem: (key: string, value: string) => void driver.set(key, value),
      removeItem: (key: string) => void driver.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });

    const storage = new InMemoryVaultStorage();
    const userId = "migrate-user";
    const outbox = createTestSyncOutboxStorage(indexedDB, `migrate-outbox-${randomUUID()}`);
  const relay = "ws://migrate-relay";

    await storage.write(userId, "sync.md", "v1");
    const head = await storage.getNoteHead(userId, "sync.md");
    await outbox.enqueue({
      userId,
      revisionId: head!.currentRevisionId!,
      vaultId: "legacy-random-id",
      status: "published",
      attemptCount: 1,
      nextAttemptAt: 0,
      relayAcks: { [relay]: "ok" },
    });
    await outbox.markPublished({
      userId,
      revisionId: head!.currentRevisionId!,
      nostrEventId: "old-event",
      relayAcks: { [relay]: "ok" },
    });

    const canonical = await reconcileSyncVaultIdentity({ userId, outbox, signer, driver: ls });
    expect(canonical).toBe(signerVaultId);
    expect(ls.getItem("0xmem.offline.vaultId")).toBe(signerVaultId);

    const row = await outbox.getEntry(userId, head!.currentRevisionId!);
    expect(row?.vaultId).toBe(signerVaultId);
    expect(row?.status).toBe("pending");
    expect(row?.relayAcks[relay]).toBe("pending");
    expect(await outbox.getPublishedEventId(userId, head!.currentRevisionId!)).toBeNull();

    await storage.write(userId, "sync.md", "v2-after-migrate");
    const headV2 = await storage.getNoteHead(userId, "sync.md");
    const createRev = await storage.getRevision(userId, head!.currentRevisionId!);
    const updateRev = await storage.getRevision(userId, headV2!.currentRevisionId!);

    const receiver = new InMemoryVaultStorage();
    const counts = await ingestRevisionBatch(receiver, userId, [createRev!, updateRev!]);
    expect(counts.applied).toBeGreaterThanOrEqual(2);
    expect(await receiver.read(userId, "sync.md")).toBe("v2-after-migrate");
  });

  test("enabling encryption does not change signer-derived wire vault id", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const signerVaultId = await deriveSyncVaultIdFromPubkey(getPublicKey(secret));
    const driver = new Map<string, string>();
    const ls = {
      getItem: (key: string) => driver.get(key) ?? null,
      setItem: (key: string, value: string) => void driver.set(key, value),
      removeItem: (key: string) => void driver.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "wire-id-pass", acknowledgedLockout: true });
    expect(driver.get(VAULT_ENCRYPTION_ENABLED_KEY)).toBe("1");
    expect(session.getWrappedRecord()?.vaultId).toBeDefined();

    const outbox = createTestSyncOutboxStorage(indexedDB, `enc-wire-${randomUUID()}`);
    const canonical = await reconcileSyncVaultIdentity({ userId: "enc-wire", outbox, signer, driver: ls });
    expect(canonical).toBe(signerVaultId);
    expect(ls.getItem("0xmem.offline.vaultId")).toBe(signerVaultId);
    expect(canonical).not.toBe(session.getWrappedRecord()?.vaultId);
  });
});