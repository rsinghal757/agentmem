import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { encryptNoteContent } from "@/lib/crypto/note-envelope";
import { generateVaultKeyMaterial } from "@/lib/crypto/vault-key";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  MemoryVaultEncryptionSettingsStorage,
  setVaultEncryptionSettingsStorage,
} from "@/lib/vault/encryption-settings-storage";
import { EncryptionPolicyVaultStorage } from "./encryption-policy-storage";
import {
  HostedPlaintextVaultWriteError,
  VaultEncryptedEnvelopeKeyMismatchError,
} from "./vault-encryption-errors";

describe("EncryptionPolicyVaultStorage restoreRevision", () => {
  const userId = "restore-policy-user";

  beforeEach(() => {
    setVaultEncryptionSettingsStorage(new MemoryVaultEncryptionSettingsStorage());
  });

  test("rejects plaintext restore when ciphertext policy is enabled", async () => {
    const settings = new MemoryVaultEncryptionSettingsStorage();
    setVaultEncryptionSettingsStorage(settings);
    await settings.setAtRestEncryptionEnabled(userId, true);

    const inner = new InMemoryVaultStorage();
    const policy = new EncryptionPolicyVaultStorage(inner, userId);
    await inner.write(userId, "note.md", "# live");
    await inner.write(userId, "note.md", "# updated");
    const revisions = await inner.listRevisions(
      userId,
      (await inner.getNoteHead(userId, "note.md"))!.noteId,
    );
    const createRevision = revisions[0]!;

    await expect(policy.restoreRevision(userId, createRevision.revisionId)).rejects.toThrow(
      HostedPlaintextVaultWriteError,
    );
  });

  test("rejects restore envelope encrypted under a different key id", async () => {
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const policy = new EncryptionPolicyVaultStorage(inner, userId);
    const active = generateVaultKeyMaterial();
    const other = generateVaultKeyMaterial();
    const liveEnvelope = await encryptNoteContent({
      vaultKey: active.vaultKey,
      keyId: active.keyId,
      userId,
      path: "note.md",
      plaintext: "live",
    });
    const staleEnvelope = await encryptNoteContent({
      vaultKey: other.vaultKey,
      keyId: other.keyId,
      userId,
      path: "note.md",
      plaintext: "old snapshot",
    });
    await inner.write(userId, "note.md", liveEnvelope);
    const head = (await inner.getNoteHead(userId, "note.md"))!;
    const revisions = await inner.listRevisions(userId, head.noteId);
    const revision = revisions[0]!;
    await inner.patchRevisionMarkdown(userId, revision.revisionId, staleEnvelope);

    await expect(policy.restoreRevision(userId, revision.revisionId)).rejects.toThrow(
      VaultEncryptedEnvelopeKeyMismatchError,
    );
  });
});