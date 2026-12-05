import { describe, expect, test } from "bun:test";
import { base64ToBytes } from "./base64";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeKeyId,
} from "./note-envelope";
import { generateVaultKeyMaterial } from "./vault-key";

describe("note envelope", () => {
  const userId = "user-1";
  const path = "notes/test.md";
  const plaintext = "---\ntitle: Secret\n---\n\nBody";

  test("round-trip encrypts with unique IVs", async () => {
    const material = generateVaultKeyMaterial();
    const a = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
    });
    const b = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
    });
    expect(a).not.toBe(b);
    expect(isEncryptedNoteEnvelope(a)).toBe(true);
    const decoded = await decryptNoteContent({
      vaultKey: material.vaultKey,
      userId,
      path,
      envelope: a,
    });
    expect(decoded).toBe(plaintext);
  });

  test("wrong vault key fails decrypt", async () => {
    const material = generateVaultKeyMaterial();
    const other = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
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

  test("tampering auth tag fails decrypt", async () => {
    const material = generateVaultKeyMaterial();
    let envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
    });
    const json = JSON.parse(
      new TextDecoder().decode(base64ToBytes(envelope.replace(/^0xmem:enc:v1:/, ""))),
    ) as { ctB64: string };
    const ct = base64ToBytes(json.ctB64);
    ct[ct.length - 1]! ^= 0xff;
    json.ctB64 = Buffer.from(ct).toString("base64");
    envelope = `0xmem:enc:v1:${Buffer.from(JSON.stringify(json)).toString("base64")}`;
    await expect(
      decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path,
        envelope,
      }),
    ).rejects.toThrow(/note_decrypt_failed/);
  });

  test("AAD binds path — swap path fails decrypt", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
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

  test("peekEnvelopeKeyId does not decrypt plaintext", () => {
    const material = generateVaultKeyMaterial();
    return encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path,
      plaintext,
    }).then((envelope) => {
      expect(peekEnvelopeKeyId(envelope)).toBe(material.keyId);
      expect(envelope.includes("Secret")).toBe(false);
    });
  });
});