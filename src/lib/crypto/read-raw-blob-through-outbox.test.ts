import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import { RelayOutboxVaultStorage } from "@/lib/vault/client/relay-outbox-vault-storage";
import { readRawVaultBlob } from "./note-migration";

describe("readRawVaultBlob through relay outbox", () => {
  test("unwraps decorator chain to underlying storage", async () => {
    const session = new VaultKeySession(null);
    const inner = new InMemoryVaultStorage();
    const encrypted = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const wrapped = new RelayOutboxVaultStorage(encrypted);
    await wrapped.write("u", "n.md", "plain");
    const raw = await readRawVaultBlob(wrapped, "u", "n.md");
    expect(raw).toBe("plain");
  });
});