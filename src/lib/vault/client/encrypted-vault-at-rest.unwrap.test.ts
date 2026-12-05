import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import { RelayOutboxVaultStorage } from "./relay-outbox-vault-storage";
import { findEncryptedVaultStorage, unwrapVaultStorageChain } from "./vault-storage-unwrap";
import { prepareLocalVaultEncryptionAtRest } from "./encrypted-vault-at-rest";
import { setClientVaultStorage } from "./local-storage";

describe("prepareLocalVaultEncryptionAtRest unwrap", () => {
  test("finds encrypted layer through relay outbox decorator", async () => {
    const session = new VaultKeySession(null);
    const inner = new InMemoryVaultStorage();
    const encrypted = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const wrapped = new RelayOutboxVaultStorage(encrypted);
    setClientVaultStorage(wrapped);
    expect(unwrapVaultStorageChain(wrapped)).toBe(inner);
    expect(findEncryptedVaultStorage(wrapped)).not.toBeNull();
    await expect(prepareLocalVaultEncryptionAtRest("user-1")).resolves.toBeUndefined();
    setClientVaultStorage(null);
  });
});