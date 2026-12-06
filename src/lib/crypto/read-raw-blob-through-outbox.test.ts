import { describe, expect, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "@/lib/crypto/encrypted-vault-storage";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { VaultKeySession } from "@/lib/crypto/vault-session";
import { RelayOutboxVaultStorage } from "@/lib/vault/client/relay-outbox-vault-storage";
import { compareAndSetRawVaultBlob } from "./vault-raw-blob-cas";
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

  test("reads ciphertext when encryption is enabled and vault is locked", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const inner = new InMemoryVaultStorage();
    const encrypted = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const wrapped = new RelayOutboxVaultStorage(encrypted);
    await wrapped.write("u", "n.md", "plain");
    session.lock();
    const raw = await readRawVaultBlob(wrapped, "u", "n.md");
    expect(raw).not.toBe("plain");
    expect(raw).not.toBeNull();
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
  });

  test("CAS reaches IndexedDB layer through outbox and encryption decorators", async () => {
    const session = new VaultKeySession(null);
    const inner = new InMemoryVaultStorage();
    const encrypted = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const wrapped = new RelayOutboxVaultStorage(encrypted);
    await wrapped.write("u", "n.md", "v1");
    const current = await readRawVaultBlob(wrapped, "u", "n.md");
    expect(current).not.toBeNull();
    const outcome = await compareAndSetRawVaultBlob(
      wrapped,
      "u",
      "n.md",
      current!,
      "v2",
    );
    expect(outcome).toBe("written");
    expect(await readRawVaultBlob(wrapped, "u", "n.md")).toBe("v2");
  });
});