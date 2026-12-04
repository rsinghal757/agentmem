import { beforeEach, describe, expect, test } from "bun:test";
import { encryptNoteContent } from "@/lib/crypto/note-envelope";
import { generateVaultKeyMaterial } from "@/lib/crypto/vault-key";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  MemoryVaultEncryptionSettingsStorage,
  setVaultEncryptionSettingsStorage,
} from "@/lib/vault/encryption-settings-storage";
import { EncryptionPolicyVaultStorage } from "@/lib/vault/server/encryption-policy-storage";
import { createVaultTools } from "@/lib/vault/tools";

describe("createVaultTools encryption policy", () => {
  const userId = "agent-user";
  let inner: InMemoryVaultStorage;
  let policy: EncryptionPolicyVaultStorage;

  beforeEach(async () => {
    inner = new InMemoryVaultStorage();
    const settings = new MemoryVaultEncryptionSettingsStorage();
    setVaultEncryptionSettingsStorage(settings);
    await settings.setAtRestEncryptionEnabled(userId, true);
    policy = new EncryptionPolicyVaultStorage(inner, userId);
  });

  test("vault_write rejects plaintext when policy enabled", async () => {
    const tools = createVaultTools(userId, { storage: policy });
    const result = (await tools.vault_write.execute!(
      { path: "note.md", content: "# Plain", reason: "test" },
      { toolCallId: "1", messages: [] },
    )) as { success: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error).toContain("Encrypted envelope required");
  });

  test("vault_link refuses encrypted source notes", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "from.md",
      plaintext: "# From\n\nBody",
    });
    await inner.write(userId, "from.md", envelope);
    const tools = createVaultTools(userId, { storage: policy });
    const result = (await tools.vault_link.execute!(
      {
        fromPath: "from.md",
        toPath: "to.md",
        context: "related",
      },
      { toolCallId: "2", messages: [] },
    )) as { success: boolean; error?: string };
    expect(result.success).toBe(false);
    expect(result.error).toContain("encrypted; unavailable to server agent");
  });

  test("vault_read reports encrypted notes without returning ciphertext", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "secret.md",
      plaintext: "# Secret",
    });
    await inner.write(userId, "secret.md", envelope);
    const tools = createVaultTools(userId, { storage: policy });
    const result = (await tools.vault_read.execute!(
      { path: "secret.md" },
      { toolCallId: "3", messages: [] },
    )) as { found: boolean; error?: string };
    expect(result.found).toBe(false);
    expect(result.error).toContain("encrypted; unavailable");
    expect(JSON.stringify(result)).not.toContain("0xmem:enc:v1:");
  });
});