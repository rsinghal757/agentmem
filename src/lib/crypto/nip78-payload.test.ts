import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { LocalKeyNostrSigner } from "@/lib/nostr/signers/local-key-signer";
import {
  decryptOxmemPayload,
  encryptOxmemPayload,
  type OxmemEncryptedPayloadV1,
} from "./nip78-payload";

const samplePayload = (): OxmemEncryptedPayloadV1 => ({
  schemaVersion: 1,
  vaultId: "vault",
  noteId: "note",
  revisionId: "rev",
  parentRevisionIds: [],
  operation: "update",
  path: "x.md",
  markdown: "secret body",
  timestamp: new Date().toISOString(),
});

describe("NIP-44 oxmem payload", () => {
  test("round-trip via memory signer", async () => {
    const secret = generateSecretKey();
    const signer = new MemoryNostrSigner(secret);
    const peer = getPublicKey(secret);
    const ciphertext = await encryptOxmemPayload(signer, peer, samplePayload());
    expect(ciphertext.includes("secret body")).toBe(false);
    const restored = await decryptOxmemPayload(signer, peer, ciphertext);
    expect(restored.markdown).toBe("secret body");
  });

  test("signer storage drift blocks nip44 after local key replaced", async () => {
    const driver = new Map<string, string>();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    const a = generateSecretKey();
    const signer = LocalKeyNostrSigner.fromSecretKey(a, {
      persist: true,
      acknowledgedRisk: true,
      driver: ls,
    });
    await signer.awaitPersistence();
    const pubkey = await signer.getPublicKey();
    const ciphertext = await encryptOxmemPayload(signer, pubkey, samplePayload());
    const b = generateSecretKey();
    const replacement = LocalKeyNostrSigner.fromSecretKey(b, {
      persist: true,
      acknowledgedRisk: true,
      driver: ls,
      replaceExisting: true,
      expectedExistingPubkey: pubkey,
    });
    await replacement.awaitPersistence();
    await expect(encryptOxmemPayload(signer, pubkey, samplePayload())).rejects.toThrow(
      /local_key_storage_changed/,
    );
    await expect(decryptOxmemPayload(signer, pubkey, ciphertext)).rejects.toThrow(
      /local_key_storage_changed/,
    );
  });
});