import { describe, expect, test } from "bun:test";
import type { NostrSigner } from "@/types/nostr-signer";
import { generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";

export function describeNostrSignerContract(
  implementationName: string,
  createSigner: () => NostrSigner | Promise<NostrSigner>,
): void {
  describe(`${implementationName} NostrSigner contract`, () => {
    test("getPublicKey returns 64-char hex", async () => {
      const signer = await createSigner();
      const pubkey = await signer.getPublicKey();
      expect(pubkey).toMatch(/^[0-9a-f]{64}$/i);
    });

    test("signEvent produces verifiable events", async () => {
      const signer = await createSigner();
      const pubkey = await signer.getPublicKey();
      const signed = await signer.signEvent({
        kind: 1,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: "contract test",
      });
      expect(signed.pubkey).toBe(pubkey);
      expect(verifyEvent(signed)).toBe(true);
    });

    test("nip44 round-trip", async () => {
      const signer = await createSigner();
      const peer = getPublicKey(generateSecretKey());
      const ciphertext = await signer.nip44Encrypt(peer, "hello vault");
      const plaintext = await signer.nip44Decrypt(peer, ciphertext);
      expect(plaintext).toBe("hello vault");
    });
  });
}