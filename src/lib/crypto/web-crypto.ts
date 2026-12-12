import { PBKDF2_SALT_BYTES, getPbkdf2IterationsForWrap } from "./constants";

/** Coerce to ArrayBuffer-backed bytes for strict DOM BufferSource typing. */
function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SubtleCrypto is not available");
  }
  return subtle;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export async function deriveAesKeyFromPassphrase(
  passphrase: string,
  salt: Uint8Array,
  iterations: number = getPbkdf2IterationsForWrap(),
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toBufferSource(salt),
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function importRawAesGcmKey(rawKey: Uint8Array): Promise<CryptoKey> {
  const subtle = getSubtle();
  return subtle.importKey("raw", toBufferSource(rawKey), { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function aesGcmEncrypt(
  key: CryptoKey,
  iv: Uint8Array,
  plaintext: Uint8Array,
  additionalData?: Uint8Array,
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const ciphertext = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toBufferSource(iv),
      additionalData: additionalData ? toBufferSource(additionalData) : undefined,
    },
    key,
    toBufferSource(plaintext),
  );
  return new Uint8Array(ciphertext);
}

export async function aesGcmDecrypt(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  additionalData?: Uint8Array,
): Promise<Uint8Array> {
  const subtle = getSubtle();
  const plaintext = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toBufferSource(iv),
      additionalData: additionalData ? toBufferSource(additionalData) : undefined,
    },
    key,
    toBufferSource(ciphertext),
  );
  return new Uint8Array(plaintext);
}

export function newPbkdf2Salt(): Uint8Array {
  return randomBytes(PBKDF2_SALT_BYTES);
}

export function newAesGcmIv(): Uint8Array {
  return randomBytes(12);
}