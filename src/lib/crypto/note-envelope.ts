import { bytesToBase64, base64ToBytes } from "./base64";
import {
  VAULT_NOTE_CIPHER_VERSION_V1,
  VAULT_NOTE_CIPHER_VERSION_V2,
  VAULT_NOTE_ENVELOPE_PREFIX,
} from "./constants";
import { assertVaultKeyMaterialUsable } from "./vault-crypto-session-guard";
import { aesGcmDecrypt, aesGcmEncrypt, importRawAesGcmKey, newAesGcmIv } from "./web-crypto";

export type NoteEnvelopeJsonV1 = {
  v: typeof VAULT_NOTE_CIPHER_VERSION_V1;
  alg: "AES-GCM";
  keyId: string;
  ivB64: string;
  ctB64: string;
};

export type NoteEnvelopeJsonV2 = {
  v: typeof VAULT_NOTE_CIPHER_VERSION_V2;
  alg: "AES-GCM";
  keyId: string;
  noteId: string;
  revisionId: string;
  ivB64: string;
  ctB64: string;
};

export type NoteEnvelopeJson = NoteEnvelopeJsonV1 | NoteEnvelopeJsonV2;

export function isEncryptedNoteEnvelope(content: string): boolean {
  return content.startsWith(VAULT_NOTE_ENVELOPE_PREFIX);
}

/** v1 AEAD: `userId\\0path` */
function noteAadV1(userId: string, path: string): Uint8Array {
  return new TextEncoder().encode(`${userId}\0${path}`);
}

/** v2 AEAD: binds path, note identity, revision, and key version. */
function noteAadV2(params: {
  userId: string;
  path: string;
  noteId: string;
  revisionId: string;
  keyId: string;
}): Uint8Array {
  const { userId, path, noteId, revisionId, keyId } = params;
  return new TextEncoder().encode(`${userId}\0${path}\0${noteId}\0${revisionId}\0${keyId}`);
}

function serializeEnvelope(inner: NoteEnvelopeJson): string {
  const json = JSON.stringify(inner);
  return `${VAULT_NOTE_ENVELOPE_PREFIX}${bytesToBase64(new TextEncoder().encode(json))}`;
}

function parseEnvelope(content: string): NoteEnvelopeJson {
  if (!isEncryptedNoteEnvelope(content)) {
    throw new Error("not_encrypted_envelope");
  }
  const payload = content.slice(VAULT_NOTE_ENVELOPE_PREFIX.length);
  const json = new TextDecoder().decode(base64ToBytes(payload));
  const parsed = JSON.parse(json) as NoteEnvelopeJson;
  if (parsed.alg !== "AES-GCM") {
    throw new Error("unsupported_envelope");
  }
  if (
    parsed.v !== VAULT_NOTE_CIPHER_VERSION_V1 &&
    parsed.v !== VAULT_NOTE_CIPHER_VERSION_V2
  ) {
    throw new Error("unsupported_envelope");
  }
  if (parsed.v === VAULT_NOTE_CIPHER_VERSION_V2) {
    const v2 = parsed as NoteEnvelopeJsonV2;
    if (typeof v2.noteId !== "string" || typeof v2.revisionId !== "string") {
      throw new Error("unsupported_envelope");
    }
  }
  return parsed;
}

export function peekEnvelopeCipherVersion(content: string): 1 | 2 | null {
  if (!isEncryptedNoteEnvelope(content)) return null;
  try {
    const inner = parseEnvelope(content);
    return inner.v;
  } catch {
    return null;
  }
}

export async function encryptNoteContent(params: {
  vaultKey: Uint8Array;
  keyId: string;
  userId: string;
  path: string;
  plaintext: string;
  noteId?: string;
  revisionId?: string;
}): Promise<string> {
  assertVaultKeyMaterialUsable(params.vaultKey);
  const aesKey = await importRawAesGcmKey(params.vaultKey);
  const iv = newAesGcmIv();

  const useV2 = Boolean(params.noteId) && Boolean(params.revisionId);
  if (useV2) {
    const aad = noteAadV2({
      userId: params.userId,
      path: params.path,
      noteId: params.noteId!,
      revisionId: params.revisionId!,
      keyId: params.keyId,
    });
    const ct = await aesGcmEncrypt(
      aesKey,
      iv,
      new TextEncoder().encode(params.plaintext),
      aad,
    );
    const inner: NoteEnvelopeJsonV2 = {
      v: VAULT_NOTE_CIPHER_VERSION_V2,
      alg: "AES-GCM",
      keyId: params.keyId,
      noteId: params.noteId!,
      revisionId: params.revisionId!,
      ivB64: bytesToBase64(iv),
      ctB64: bytesToBase64(ct),
    };
    return serializeEnvelope(inner);
  }

  const aad = noteAadV1(params.userId, params.path);
  const ct = await aesGcmEncrypt(aesKey, iv, new TextEncoder().encode(params.plaintext), aad);
  const inner: NoteEnvelopeJsonV1 = {
    v: VAULT_NOTE_CIPHER_VERSION_V1,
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
  noteId?: string;
  revisionId?: string;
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
      noteId: params.noteId,
      revisionId: params.revisionId,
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
  noteId?: string;
  revisionId?: string;
}): Promise<string> {
  const inner = parseEnvelope(params.envelope);
  if (params.expectedKeyId && inner.keyId !== params.expectedKeyId) {
    throw new Error("vault_key_id_mismatch");
  }
  assertVaultKeyMaterialUsable(params.vaultKey);
  const aesKey = await importRawAesGcmKey(params.vaultKey);
  let aad: Uint8Array;
  if (inner.v === VAULT_NOTE_CIPHER_VERSION_V2) {
    const innerV2 = inner as NoteEnvelopeJsonV2;
    const expectedNoteId =
      params.noteId !== undefined && params.noteId !== ""
        ? params.noteId
        : undefined;
    const expectedRevisionId =
      params.revisionId !== undefined && params.revisionId !== ""
        ? params.revisionId
        : undefined;
    if (expectedNoteId !== undefined && expectedNoteId !== innerV2.noteId) {
      throw new Error("note_decrypt_failed");
    }
    if (
      expectedRevisionId !== undefined &&
      expectedRevisionId !== innerV2.revisionId
    ) {
      throw new Error("note_decrypt_failed");
    }
    const noteIdForAad = expectedNoteId ?? innerV2.noteId;
    const revisionIdForAad = expectedRevisionId ?? innerV2.revisionId;
    aad = noteAadV2({
      userId: params.userId,
      path: params.path,
      noteId: noteIdForAad,
      revisionId: revisionIdForAad,
      keyId: inner.keyId,
    });
  } else {
    aad = noteAadV1(params.userId, params.path);
  }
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