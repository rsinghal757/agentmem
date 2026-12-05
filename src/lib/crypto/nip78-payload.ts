import type { NostrSigner } from "@/types/nostr-signer";

/** Minimal private sync payload (PR 09 will extend wire tags). */
export type OxmemEncryptedPayloadV1 = {
  schemaVersion: 1;
  vaultId: string;
  noteId: string;
  revisionId: string;
  path: string;
  markdown: string;
  updatedAt: string;
};

export async function encryptOxmemPayload(
  signer: NostrSigner,
  recipientPubkeyHex: string,
  payload: OxmemEncryptedPayloadV1,
): Promise<string> {
  return signer.nip44Encrypt(recipientPubkeyHex, JSON.stringify(payload));
}

export async function decryptOxmemPayload(
  signer: NostrSigner,
  authorPubkeyHex: string,
  ciphertext: string,
): Promise<OxmemEncryptedPayloadV1> {
  const plaintext = await signer.nip44Decrypt(authorPubkeyHex, ciphertext);
  const parsed = JSON.parse(plaintext) as OxmemEncryptedPayloadV1;
  if (parsed.schemaVersion !== 1) {
    throw new Error("unsupported_payload_schema");
  }
  return parsed;
}