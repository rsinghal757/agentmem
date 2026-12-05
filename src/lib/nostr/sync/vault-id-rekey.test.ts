import { afterEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { randomUUID } from "node:crypto";
import { createTestSyncOutboxStorage } from "./outbox-storage";
import { reconcileSyncVaultIdentity, resetSyncCoordinatorForTests } from "./sync-coordinator";
import {
  resetVaultKeySessionForTests,
  VaultKeySession,
} from "@/lib/crypto/vault-session";
import {
  VAULT_ENCRYPTION_ENABLED_KEY,
  WRAPPED_VAULT_KEY_STORAGE_KEY,
} from "@/lib/crypto/constants";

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

  test("rekeys outbox rows when offline vault id differs from encryption vault id", async () => {
    resetSyncCoordinatorForTests();
    const outbox = createTestSyncOutboxStorage(indexedDB, `outbox-rekey-${randomUUID()}`);
    const driver = new Map<string, string>([
      ["0xmem.offline.vaultId", "offline-id"],
      [VAULT_ENCRYPTION_ENABLED_KEY, "1"],
      [
        WRAPPED_VAULT_KEY_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          vaultId: "encryption-vault-id",
          keyId: "k",
          kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 1, saltB64: "c2FsdA==" },
          wrap: { ivB64: "aXY=", ciphertextB64: "Y2lw" },
          createdAt: new Date().toISOString(),
          acknowledgedLockout: true,
        }),
      ],
    ]);
    const ls = {
      getItem: (key: string) => driver.get(key) ?? null,
      setItem: (key: string, value: string) => void driver.set(key, value),
      removeItem: (key: string) => void driver.delete(key),
    };
    Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true });
    resetVaultKeySessionForTests(new VaultKeySession(ls));

    const userId = "rekey-user";
    await outbox.enqueue({
      userId,
      revisionId: "r1",
      vaultId: "offline-id",
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: Date.now(),
      relayAcks: { "ws://r": "pending" },
    });
    const canonical = await reconcileSyncVaultIdentity({ userId, outbox, driver: ls, signer: null });
    expect(canonical).toBe("encryption-vault-id");
    expect(ls.getItem("0xmem.offline.vaultId")).toBe("encryption-vault-id");
    const row = await outbox.getEntry(userId, "r1");
    expect(row?.vaultId).toBe("encryption-vault-id");
  });
});