import type { NostrSigner } from "@/types/nostr-signer";
import type { RevisionOperation } from "@/types/vault";

/** Private sync payload decrypted from kind 78 `content` (NIP-44). */
export type OxmemEncryptedPayloadV1 = {
  schemaVersion: 1;
  vaultId: string;
  noteId: string;
  revisionId: string;
  parentRevisionIds: string[];
  operation: RevisionOperation;
  path: string;
  markdown: string;
  timestamp: string;
  meta?: Record<string, unknown>;
};

export function revisionToOxmemPayload(input: {
  vaultId: string;
  revisionId: string;
  noteId: string;
  parentRevisionIds: string[];
  operation: RevisionOperation;
  path: string;
  markdown: string;
  timestamp: number;
  meta?: Record<string, unknown>;
}): OxmemEncryptedPayloadV1 {
  return {
    schemaVersion: 1,
    vaultId: input.vaultId,
    noteId: input.noteId,
    revisionId: input.revisionId,
    parentRevisionIds: [...input.parentRevisionIds],
    operation: input.operation,
    path: input.path,
    markdown: input.markdown,
    timestamp: new Date(input.timestamp).toISOString(),
    meta: input.meta,
  };
}

export async function encryptOxmemPayload(
  signer: NostrSigner,
  recipientPubkeyHex: string,
  payload: OxmemEncryptedPayloadV1,
): Promise<string> {
  return signer.nip44Encrypt(recipientPubkeyHex, JSON.stringify(payload));
}

function parsePayloadJson(plaintext: string): OxmemEncryptedPayloadV1 {
  const parsed = JSON.parse(plaintext) as Partial<OxmemEncryptedPayloadV1> & {
    updatedAt?: string;
  };
  if (parsed.schemaVersion !== 1) {
    throw new Error("unsupported_payload_schema");
  }
  const timestamp = parsed.timestamp ?? parsed.updatedAt;
  if (
    typeof parsed.vaultId !== "string" ||
    typeof parsed.noteId !== "string" ||
    typeof parsed.revisionId !== "string" ||
    typeof parsed.path !== "string" ||
    typeof parsed.markdown !== "string" ||
    typeof timestamp !== "string" ||
    !Array.isArray(parsed.parentRevisionIds) ||
    typeof parsed.operation !== "string"
  ) {
    throw new Error("malformed_payload");
  }
  return {
    schemaVersion: 1,
    vaultId: parsed.vaultId,
    noteId: parsed.noteId,
    revisionId: parsed.revisionId,
    parentRevisionIds: parsed.parentRevisionIds.filter((id) => typeof id === "string"),
    operation: parsed.operation as RevisionOperation,
    path: parsed.path,
    markdown: parsed.markdown,
    timestamp,
    meta: parsed.meta,
  };
}

export async function decryptOxmemPayload(
  signer: NostrSigner,
  authorPubkeyHex: string,
  ciphertext: string,
): Promise<OxmemEncryptedPayloadV1> {
  const plaintext = await signer.nip44Decrypt(authorPubkeyHex, ciphertext);
  return parsePayloadJson(plaintext);
}

export function decryptOxmemPayloadFromPlaintext(plaintext: string): OxmemEncryptedPayloadV1 {
  return parsePayloadJson(plaintext);
}