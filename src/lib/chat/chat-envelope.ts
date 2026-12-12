import { bytesToBase64, base64ToBytes } from "@/lib/crypto/base64";
import { aesGcmDecrypt, aesGcmEncrypt, importRawAesGcmKey, newAesGcmIv } from "@/lib/crypto/web-crypto";
import { assertVaultKeyMaterialUsable } from "@/lib/crypto/vault-crypto-session-guard";
import { getVaultKeySession } from "@/lib/crypto/vault-session";

export const CHAT_ENVELOPE_PREFIX = "0xmem:chat-enc:v1:";

/** Thread-level preview rows use a stable sentinel message uuid in AAD. */
export const CHAT_THREAD_PREVIEW_MESSAGE_UUID = "thread-preview";

export type ChatEnvelopeField = "content" | "parts" | "preview";

type ChatEnvelopeJson = {
  v: 1;
  alg: "AES-GCM";
  keyId: string;
  ivB64: string;
  ctB64: string;
};

function chatAad(params: {
  scopeId: string;
  threadId: string;
  messageUuid: string;
  field: ChatEnvelopeField;
}): Uint8Array {
  return new TextEncoder().encode(
    `${params.scopeId}\0chat\0${params.threadId}\0${params.messageUuid}\0${params.field}`,
  );
}

function serializeEnvelope(inner: ChatEnvelopeJson): string {
  return `${CHAT_ENVELOPE_PREFIX}${bytesToBase64(
    new TextEncoder().encode(JSON.stringify(inner)),
  )}`;
}

function parseEnvelope(value: string): ChatEnvelopeJson {
  if (!isChatEnvelope(value)) {
    throw new Error("not_chat_envelope");
  }
  const payload = value.slice(CHAT_ENVELOPE_PREFIX.length);
  const parsed = JSON.parse(
    new TextDecoder().decode(base64ToBytes(payload)),
  ) as ChatEnvelopeJson;
  if (parsed.v !== 1 || parsed.alg !== "AES-GCM") {
    throw new Error("unsupported_chat_envelope");
  }
  return parsed;
}

export function isChatEnvelope(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(CHAT_ENVELOPE_PREFIX);
}

/** True when the active vault has at-rest encryption configured. */
export function shouldEncryptChatAtRest(): boolean {
  try {
    return getVaultKeySession().hasWrappedKey();
  } catch {
    return false;
  }
}

export function isChatVaultSessionUnlocked(): boolean {
  try {
    return getVaultKeySession().isUnlocked();
  } catch {
    return false;
  }
}

export async function encryptChatField(params: {
  plaintext: string;
  scopeId: string;
  threadId: string;
  messageUuid: string;
  field: ChatEnvelopeField;
}): Promise<string> {
  const unlocked = getVaultKeySession().getUnlocked();
  if (!unlocked) {
    throw new Error("chat_encryption_requires_unlocked_vault");
  }
  assertVaultKeyMaterialUsable(unlocked.vaultKey);
  const aesKey = await importRawAesGcmKey(unlocked.vaultKey);
  const iv = newAesGcmIv();
  const aad = chatAad(params);
  const ct = await aesGcmEncrypt(
    aesKey,
    iv,
    new TextEncoder().encode(params.plaintext),
    aad,
  );
  return serializeEnvelope({
    v: 1,
    alg: "AES-GCM",
    keyId: unlocked.keyId,
    ivB64: bytesToBase64(iv),
    ctB64: bytesToBase64(ct),
  });
}

export async function decryptChatField(params: {
  envelope: string;
  scopeId: string;
  threadId: string;
  messageUuid: string;
  field: ChatEnvelopeField;
}): Promise<string> {
  const unlocked = getVaultKeySession().getUnlocked();
  if (!unlocked) {
    throw new Error("chat_decryption_requires_unlocked_vault");
  }
  const inner = parseEnvelope(params.envelope);
  const entry =
    unlocked.decryptKeyRing.find((k) => k.keyId === inner.keyId) ??
    (unlocked.keyId === inner.keyId
      ? { keyId: unlocked.keyId, vaultKey: unlocked.vaultKey }
      : unlocked.decryptKeyRing[0]);
  if (!entry) {
    throw new Error("chat_vault_key_ring_empty");
  }
  assertVaultKeyMaterialUsable(entry.vaultKey);
  const aesKey = await importRawAesGcmKey(entry.vaultKey);
  const plain = await aesGcmDecrypt(
    aesKey,
    base64ToBytes(inner.ivB64),
    base64ToBytes(inner.ctB64),
    chatAad(params),
  );
  return new TextDecoder().decode(plain);
}

/**
 * Encrypt a chat field when vault encryption is active and unlocked.
 * When encryption is configured but locked, refuse to persist plaintext.
 * When encryption is not configured, return plaintext unchanged.
 */
export async function sealChatFieldForStorage(params: {
  value: string | null;
  scopeId: string;
  threadId: string;
  messageUuid: string;
  field: ChatEnvelopeField;
}): Promise<string | null> {
  if (params.value == null) {
    return null;
  }
  if (isChatEnvelope(params.value)) {
    return params.value;
  }
  if (!shouldEncryptChatAtRest()) {
    return params.value;
  }
  if (!isChatVaultSessionUnlocked()) {
    throw new Error("chat_refuse_plaintext_while_vault_locked");
  }
  return encryptChatField({
    plaintext: params.value,
    scopeId: params.scopeId,
    threadId: params.threadId,
    messageUuid: params.messageUuid,
    field: params.field,
  });
}

/**
 * Decrypt a chat field when possible. Legacy plaintext passes through.
 * Locked / unavailable sessions return empty string for envelopes (fail closed UX).
 */
export async function openChatFieldFromStorage(params: {
  value: string | null;
  scopeId: string;
  threadId: string;
  messageUuid: string;
  field: ChatEnvelopeField;
}): Promise<string | null> {
  if (params.value == null) {
    return null;
  }
  if (!isChatEnvelope(params.value)) {
    return params.value;
  }
  if (!isChatVaultSessionUnlocked()) {
    return params.field === "parts" ? "[]" : "";
  }
  try {
    return await decryptChatField({
      envelope: params.value,
      scopeId: params.scopeId,
      threadId: params.threadId,
      messageUuid: params.messageUuid,
      field: params.field,
    });
  } catch {
    return params.field === "parts" ? "[]" : "";
  }
}
