import { describe, expect, test } from "bun:test";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { hostedVaultReadMetadata } from "@/lib/vault/server/encryption-policy";
import { MemoryVaultEncryptionSettingsStorage } from "@/lib/vault/encryption-settings-storage";

describe("hosted vault encryption policy", () => {
  test("server metadata hides markdown fields for envelopes", async () => {
    const material = await import("@/lib/crypto/vault-key").then((m) => m.generateVaultKeyMaterial());
    const envelope = await import("@/lib/crypto/note-envelope").then((m) =>
      m.encryptNoteContent({
        vaultKey: material.vaultKey,
        keyId: material.keyId,
        userId: "server-user",
        path: "private.md",
        plaintext: "# Secret title\n\n[[wikilink]]",
      }),
    );
    const meta = hostedVaultReadMetadata(envelope);
    expect(meta.encrypted).toBe(true);
    expect(meta.wikilinks).toEqual([]);
    expect(meta.wordCount).toBe(0);
    expect(isEncryptedNoteEnvelope(envelope)).toBe(true);
  });

  test("memory encryption settings storage toggles flag without key material", async () => {
    const store = new MemoryVaultEncryptionSettingsStorage();
    await store.setAtRestEncryptionEnabled("user", true);
    const settings = await store.getSettings("user");
    expect(settings?.atRestEncryptionEnabled).toBe(true);
    expect(Object.keys(settings ?? {})).not.toContain("vaultKey");
  });
});