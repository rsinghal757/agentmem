import { describe, expect, test } from "bun:test";
import {
  assertHostedPutCiphertext,
  encryptHostedVaultBody,
} from "@/lib/crypto/hosted-vault-transport";
import { generateVaultKeyMaterial, wrapVaultKey } from "@/lib/crypto/vault-key";
import { VaultKeySession } from "@/lib/crypto/vault-session";

describe("hosted vault transport", () => {
  test("rejects plaintext PUT when encryption required", () => {
    expect(() =>
      assertHostedPutCiphertext({ encryptionRequired: true, content: "# Hello" }),
    ).toThrow(/hosted_plaintext_rejected/);
  });

  test("encrypted PUT body omits markdown plaintext", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const session = new VaultKeySession(ls);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const unlocked = session.getUnlocked()!;
    const outbound = await encryptHostedVaultBody({
      session: unlocked,
      userId: "u1",
      path: "note.md",
      plaintext: "# Title\n\nSecret paragraph",
      noteId: "note-1",
      revisionId: "rev-1",
    });
    expect(outbound.includes("Secret")).toBe(false);
    expect(() =>
      assertHostedPutCiphertext({ encryptionRequired: true, content: outbound }),
    ).not.toThrow();
  });

  test("wrap export never includes raw vault key", async () => {
    const material = generateVaultKeyMaterial();
    const record = await wrapVaultKey(material.vaultKey, "pw", {
      vaultId: material.vaultId,
      keyId: material.keyId,
      acknowledgedLockout: true,
    });
    const json = JSON.stringify(record);
    expect(json.includes(Buffer.from(material.vaultKey).toString("hex"))).toBe(false);
  });
});