import { afterEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { deriveSyncVaultIdFromPubkey } from "@/lib/nostr/relay/local-vault-id";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import {
  resetVaultKeySessionForTests,
  VaultKeySession,
} from "@/lib/crypto/vault-session";

describe("reconcileSyncVaultIdentity", () => {
  const previousLocalStorage = globalThis.localStorage;

  afterEach(() => {
    resetSyncCoordinatorForTests();
    resetVaultKeySessionForTests(new VaultKeySession(null));
    Object.defineProperty(globalThis, "localStorage", {
      value: previousLocalStorage,
      configurable: true,
    });
  });

  test("rekeys outbox rows from legacy offline id to signer-derived id and invalidates publication", async () => {
    resetSyncCoordinatorForTests();
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const signerVaultId = await deriveSyncVaultIdFromPubkey(getPublicKey(secret));
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-rekey-${randomUUID()}`);
    const driver = new Map<string, string>([["0xmem.offline.vaultId", "offline-id"]]);
    const ls = {
      getItem: (key: string) => driver.get(key) ?? null,
      setItem: (key: string, value: string) => void driver.set(key, value),
      removeItem: (key: string) => void driver.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });
    resetVaultKeySessionForTests(new VaultKeySession(ls));

    const userId = "rekey-user";
    const relay = "ws://r";
    await outbox.enqueue({
      userId,
      revisionId: "r1",
      vaultId: "offline-id",
      status: "published",
      attemptCount: 1,
      nextAttemptAt: 0,
      relayAcks: { [relay]: "ok" },
    });
    await outbox.markPublished({
      userId,
      revisionId: "r1",
      nostrEventId: "evt",
      relayAcks: { [relay]: "ok" },
    });

    const canonical = await reconcileSyncVaultIdentity({ userId, outbox, driver: ls, signer });
    expect(canonical).toBe(signerVaultId);
    expect(ls.getItem("0xmem.offline.vaultId")).toBe(signerVaultId);
    const row = await outbox.getEntry(userId, "r1");
    expect(row?.vaultId).toBe(signerVaultId);
    expect(row?.status).toBe("pending");
    expect(row?.relayAcks[relay]).toBe("pending");
    expect(await outbox.getPublishedEventId(userId, "r1")).toBeNull();
  });
});