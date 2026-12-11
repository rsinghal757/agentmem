import { afterEach, describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { deriveSyncVaultIdFromPubkey } from "@/lib/nostr/relay/local-vault-id";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { ingestRevisionBatch } from "./inbox-batch";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "@/lib/crypto/vault-session";

function memoryDriver() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("signer-derived vault identity convergence", () => {
  const previousLocalStorage = globalThis.localStorage;

  afterEach(() => {
    resetSyncCoordinatorForTests();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    Object.defineProperty(globalThis, "localStorage", {
      value: previousLocalStorage,
      configurable: true,
    });
  });

  test("two fresh vaults with the same signer share vault id and converge on ingest", async () => {
    resetSyncCoordinatorForTests();
    const secret = generateSecretKey();
    const signerA = new MemoryNostrSigner(secret);
    const signerB = new MemoryNostrSigner(secret);
    const driverA = memoryDriver();
    const driverB = memoryDriver();
    Object.defineProperty(globalThis, "localStorage", { value: driverA, configurable: true });

    const outboxA = createTestSyncOutboxStorage(indexedDB, `conv-a-${randomUUID()}`);
    const outboxB = createTestSyncOutboxStorage(indexedDB, `conv-b-${randomUUID()}`);
    const vaultA = await reconcileSyncVaultIdentity({ userId: "u", outbox: outboxA, signer: signerA, driver: driverA });
    Object.defineProperty(globalThis, "localStorage", { value: driverB, configurable: true });
    const vaultB = await reconcileSyncVaultIdentity({ userId: "u", outbox: outboxB, signer: signerB, driver: driverB });
    expect(vaultA).toBe(vaultB);

    const storageA = new InMemoryVaultStorage();
    const storageB = new InMemoryVaultStorage();
    const create = createNoteRevision({
      noteId: "shared-note",
      revisionId: "rev-1",
      path: "shared.md",
      markdown: "same signer",
      operation: "create",
      parentRevisionIds: [],
    });
    await ingestRevisionBatch(storageB, "u", [create]);
    expect(await storageB.read("u", "shared.md")).toBe("same signer");
    await ingestRevisionBatch(storageA, "u", [create]);
    expect(await storageA.read("u", "shared.md")).toBe("same signer");
  });

  test("encrypted vault keeps signer-derived wire vault id for reconcile", async () => {
    resetSyncCoordinatorForTests();
    const driver = memoryDriver();
    const session = new VaultKeySession(driver);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "signer-conv-passphrase", acknowledgedLockout: true });
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const outbox = createTestSyncOutboxStorage(indexedDB, `enc-conv-${randomUUID()}`);
    const vaultId = await reconcileSyncVaultIdentity({ userId: "enc-u", outbox, signer, driver });
    expect(vaultId).toBe(await deriveSyncVaultIdFromPubkey(getPublicKey(secret)));
    expect(vaultId).not.toBe(session.getWrappedRecord()?.vaultId);

    const inner = new InMemoryVaultStorage();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await storage.write("enc-u", "enc.md", "secret");
    const head = await storage.getNoteHead("enc-u", "enc.md");
    const rev = await storage.getRevision("enc-u", head!.currentRevisionId!);
    const receiver = new EncryptedVaultStorage(new InMemoryVaultStorage(), buildVaultCryptoAccess(session));
    const counts = await ingestRevisionBatch(receiver, "enc-u", [rev!]);
    expect(counts.applied).toBe(1);
    expect(await receiver.read("enc-u", "enc.md")).toBe("secret");
  });
});