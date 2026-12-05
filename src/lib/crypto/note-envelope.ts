import { bytesToBase64, base64ToBytes } from "./base64";
import {
  VAULT_NOTE_CIPHER_VERSION,
  VAULT_NOTE_ENVELOPE_PREFIX,
} from "./constants";
import { assertVaultKeyMaterialUsable } from "./vault-crypto-session-guard";
import { aesGcmDecrypt, aesGcmEncrypt, importRawAesGcmKey, newAesGcmIv } from "./web-crypto";

export type NoteEnvelopeJsonV1 = {
  v: typeof VAULT_NOTE_CIPHER_VERSION;
  alg: "AES-GCM";
  keyId: string;
  ivB64: string;
  ctB64: string;
};

export function isEncryptedNoteEnvelope(content: string): boolean {
  return content.startsWith(VAULT_NOTE_ENVELOPE_PREFIX);
}

/** AEAD binds ciphertext to the vault path at write time (`userId\\0path`). Moves must re-wrap. */
function noteAad(userId: string, path: string): Uint8Array {
  return new TextEncoder().encode(`${userId}\0${path}`);
}

function serializeEnvelope(inner: NoteEnvelopeJsonV1): string {
  const json = JSON.stringify(inner);
  return `${VAULT_NOTE_ENVELOPE_PREFIX}${bytesToBase64(new TextEncoder().encode(json))}`;
}

function parseEnvelope(content: string): NoteEnvelopeJsonV1 {
  if (!isEncryptedNoteEnvelope(content)) {
    throw new Error("not_encrypted_envelope");
  }
  const payload = content.slice(VAULT_NOTE_ENVELOPE_PREFIX.length);
  const json = new TextDecoder().decode(base64ToBytes(payload));
  const parsed = JSON.parse(json) as NoteEnvelopeJsonV1;
  if (parsed.v !== VAULT_NOTE_CIPHER_VERSION || parsed.alg !== "AES-GCM") {
    throw new Error("unsupported_envelope");
  }
  return parsed;
}

export async function encryptNoteContent(params: {
  vaultKey: Uint8Array;
  keyId: string;
  userId: string;
  path: string;
  plaintext: string;
}): Promise<string> {
  assertVaultKeyMaterialUsable(params.vaultKey);
  const aesKey = await importRawAesGcmKey(params.vaultKey);
  const iv = newAesGcmIv();
  const aad = noteAad(params.userId, params.path);
  const ct = await aesGcmEncrypt(aesKey, iv, new TextEncoder().encode(params.plaintext), aad);
  const inner: NoteEnvelopeJsonV1 = {
    v: VAULT_NOTE_CIPHER_VERSION,
    alg: "AES-GCM",
    keyId: params.keyId,
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(ct),
  };
  return serializeEnvelope(inner);
}

export type VaultKeyRingEntry = { keyId: string; vaultKey: Uint8Array };

type DecryptKeyRingHook = (run: () => Promise<string>) => Promise<string>;
let decryptKeyRingHookForTests: DecryptKeyRingHook | null = null;

/** Test hook to simulate peer locks between decrypt await points. */
export function setDecryptKeyRingHookForTests(hook: DecryptKeyRingHook | null): void {
  decryptKeyRingHookForTests = hook;
}

export async function decryptNoteContentWithKeyRing(params: {
  keyRing: VaultKeyRingEntry[];
  userId: string;
  path: string;
  envelope: string;
}): Promise<string> {
  const envelopeKeyId = peekEnvelopeKeyId(params.envelope);
  if (!envelopeKeyId) {
    throw new Error("not_encrypted_envelope");
  }
  const entry =
    params.keyRing.find((k) => k.keyId === envelopeKeyId) ?? params.keyRing[0];
  if (!entry) {
    throw new Error("vault_key_ring_empty");
  }
  const run = () =>
    decryptNoteContent({
      vaultKey: entry.vaultKey,
      userId: params.userId,
      path: params.path,
      envelope: params.envelope,
    });
  if (decryptKeyRingHookForTests) {
    return decryptKeyRingHookForTests(run);
  }
  return run();
}

export async function decryptNoteContent(params: {
  vaultKey: Uint8Array;
  expectedKeyId?: string;
  userId: string;
  path: string;
  envelope: string;
}): Promise<string> {
  const inner = parseEnvelope(params.envelope);
  if (params.expectedKeyId && inner.keyId !== params.expectedKeyId) {
    throw new Error("vault_key_id_mismatch");
  }
  assertVaultKeyMaterialUsable(params.vaultKey);
  const aesKey = await importRawAesGcmKey(params.vaultKey);
  const aad = noteAad(params.userId, params.path);
  try {
    const plaintext = await aesGcmDecrypt(
      aesKey,
      base64ToBytes(inner.ivB64),
      base64ToBytes(inner.ctB64),
      aad,
    );
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new Error("note_decrypt_failed");
  }
}

/** Returns inner JSON for inspection without decrypting (tests / server guard). */
export function peekEnvelopeKeyId(content: string): string | null {
  if (!isEncryptedNoteEnvelope(content)) return null;
  try {
    return parseEnvelope(content).keyId;
  } catch {
    return null;
  }
}