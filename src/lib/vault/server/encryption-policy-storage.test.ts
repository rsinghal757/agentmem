import { beforeEach, describe, expect, test } from "bun:test";
import { encryptNoteContent } from "@/lib/crypto/note-envelope";
import { generateVaultKeyMaterial } from "@/lib/crypto/vault-key";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  MemoryVaultEncryptionSettingsStorage,
  setVaultEncryptionSettingsStorage,
} from "@/lib/vault/encryption-settings-storage";
import { EncryptionPolicyVaultStorage } from "./encryption-policy-storage";
import {
  HostedPlaintextVaultWriteError,
  VaultEncryptedPlaintextOverwriteError,
  VaultServerEncryptedNoteError,
} from "./vault-encryption-errors";

describe("EncryptionPolicyVaultStorage", () => {
  const userId = "policy-user";
  let inner: InMemoryVaultStorage;
  let policy: EncryptionPolicyVaultStorage;

  beforeEach(async () => {
    inner = new InMemoryVaultStorage();
    setVaultEncryptionSettingsStorage(new MemoryVaultEncryptionSettingsStorage());
    policy = new EncryptionPolicyVaultStorage(inner, userId);
  });

  test("rejects plaintext write when ciphertext policy enabled", async () => {
    const settings = new MemoryVaultEncryptionSettingsStorage();
    setVaultEncryptionSettingsStorage(settings);
    await settings.setAtRestEncryptionEnabled(userId, true);

    await expect(policy.write(userId, "note.md", "# Hello")).rejects.toThrow(
      HostedPlaintextVaultWriteError,
    );
  });

  test("allows ciphertext write when policy enabled", async () => {
    const settings = new MemoryVaultEncryptionSettingsStorage();
    setVaultEncryptionSettingsStorage(settings);
    await settings.setAtRestEncryptionEnabled(userId, true);
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "note.md",
      plaintext: "# Secret",
    });
    await policy.write(userId, "note.md", envelope);
    expect(await inner.read(userId, "note.md")).toBe(envelope);
  });

  test("read throws for encrypted notes (server agent path)", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "note.md",
      plaintext: "# Secret",
    });
    await inner.write(userId, "note.md", envelope);
    await expect(policy.read(userId, "note.md")).rejects.toThrow(
      VaultServerEncryptedNoteError,
    );
  });

  test("blocks plaintext overwrite of encrypted envelope", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "note.md",
      plaintext: "# Secret",
    });
    await inner.write(userId, "note.md", envelope);
    await expect(policy.write(userId, "note.md", "# Plain overwrite")).rejects.toThrow(
      VaultEncryptedPlaintextOverwriteError,
    );
  });

  test("delete still works on encrypted notes", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "note.md",
      plaintext: "# Secret",
    });
    await inner.write(userId, "note.md", envelope);
    await policy.delete(userId, "note.md");
    expect(await inner.exists(userId, "note.md")).toBe(false);
  });
});