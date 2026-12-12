import { describe, expect, test } from "bun:test";
import {
  decryptNoteContent,
  encryptNoteContent,
  peekEnvelopeCipherVersion,
} from "./note-envelope";
import { generateVaultKeyMaterial } from "./vault-key";

describe("note envelope v2 AEAD binding", () => {
  const userId = "user-v2";
  const path = "notes/bind.md";
  const noteId = "note-abc";
  const revisionId = "rev-xyz";
  const plaintext = "secret-body";

  test("new envelopes default to v2 when noteId and revisionId provided", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
      noteId,
      revisionId,
    });
    expect(peekEnvelopeCipherVersion(envelope)).toBe(2);
    const decoded = await decryptNoteContent({
      vaultKey: material.vaultKey,
      userId,
      path,
      envelope,
      noteId,
      revisionId,
    });
    expect(decoded).toBe(plaintext);
  });

  test("swapped path fails decrypt", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
      noteId,
      revisionId,
    });
    await expect(
      decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path: "other.md",
        envelope,
        noteId,
        revisionId,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("swapped path fails v2 decrypt (AAD bind)", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
      noteId,
      revisionId,
    });
    await expect(
      decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path: "other.md",
        envelope,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("wrong keyId in envelope metadata fails decrypt", async () => {
    const material = generateVaultKeyMaterial();
    const other = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
      noteId,
      revisionId,
    });
    await expect(
      decryptNoteContent({
        vaultKey: other.vaultKey,
        userId,
        path,
        envelope,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("rejects v2 envelope when caller expects a different revision at same path", async () => {
    const material = generateVaultKeyMaterial();
    const oldRevision = "rev-old";
    const newRevision = "rev-new";
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext: "older-revision-body",
      noteId,
      revisionId: oldRevision,
    });
    await expect(
      decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path,
        envelope,
        noteId,
        revisionId: newRevision,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("rejects v2 envelope substituted from another note at the same path", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext: "other-note",
      noteId: "note-other",
      revisionId: "rev-1",
    });
    await expect(
      decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path,
        envelope,
        noteId,
        revisionId,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("legacy v1 envelope still decrypts", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
    });
    expect(peekEnvelopeCipherVersion(envelope)).toBe(1);
    expect(
      await decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path,
        envelope,
      }),
    ).toBe(plaintext);
  });
});