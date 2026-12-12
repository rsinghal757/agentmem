import { bytesToBase64, base64ToBytes } from "./base64";
import {
  AES_GCM_IV_BYTES,
  PBKDF2_ITERATIONS,
  PBKDF2_ITERATIONS_MIN_FLOOR,
  VAULT_KEY_BYTES,
  VAULT_KEY_WRAP_VERSION_V1,
  VAULT_KEY_WRAP_VERSION_V2,
  getPbkdf2IterationsForWrap,
} from "./constants";
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  deriveAesKeyFromPassphrase,
  importRawAesGcmKey,
  newAesGcmIv,
  newPbkdf2Salt,
  randomBytes,
} from "./web-crypto";

type WrappedVaultKeyKdf = {
  name: "PBKDF2";
  hash: "SHA-256";
  iterations: number;
  saltB64: string;
};

type WrappedVaultKeyWrap = {
  ivB64: string;
  ciphertextB64: string;
};

export type WrappedVaultKeyRecordV1 = {
  version: typeof VAULT_KEY_WRAP_VERSION_V1;
  vaultId: string;
  keyId: string;
  kdf: WrappedVaultKeyKdf;
  wrap: WrappedVaultKeyWrap;
  createdAt: string;
  acknowledgedLockout: boolean;
};

export type WrappedVaultKeyRecordV2 = {
  version: typeof VAULT_KEY_WRAP_VERSION_V2;
  vaultId: string;
  keyId: string;
  kdf: WrappedVaultKeyKdf;
  wrap: WrappedVaultKeyWrap;
  createdAt: string;
  acknowledgedLockout: boolean;
};

export type WrappedVaultKeyRecord = WrappedVaultKeyRecordV1 | WrappedVaultKeyRecordV2;

function wrapAadV2(vaultId: string, keyId: string): Uint8Array {
  return new TextEncoder().encode(`${vaultId}\0${keyId}`);
}

export function generateVaultKeyMaterial(): { vaultKey: Uint8Array; vaultId: string; keyId: string } {
  return {
    vaultKey: randomBytes(VAULT_KEY_BYTES),
    vaultId: crypto.randomUUID(),
    keyId: bytesToBase64(randomBytes(16)).replace(/=/g, "").slice(0, 22),
  };
}

function pbkdf2IterationFloor(): number {
  const target = getPbkdf2IterationsForWrap();
  if (target < PBKDF2_ITERATIONS_MIN_FLOOR) {
    return target;
  }
  return PBKDF2_ITERATIONS_MIN_FLOOR;
}

function assertKdfIterationsAllowed(iterations: number): void {
  if (!Number.isFinite(iterations) || iterations < pbkdf2IterationFloor()) {
    throw new Error("vault_kdf_iterations_too_weak");
  }
}

export async function wrapVaultKey(
  vaultKey: Uint8Array,
  passphrase: string,
  meta: { vaultId: string; keyId: string; acknowledgedLockout: boolean },
): Promise<WrappedVaultKeyRecordV2> {
  if (vaultKey.length !== VAULT_KEY_BYTES) {
    throw new Error("vault_key_invalid_length");
  }
  if (!meta.acknowledgedLockout) {
    throw new Error("lockout_acknowledgement_required");
  }
  const iterations = getPbkdf2IterationsForWrap();
  const salt = newPbkdf2Salt();
  const wrappingKey = await deriveAesKeyFromPassphrase(passphrase, salt, iterations);
  const iv = newAesGcmIv();
  const aad = wrapAadV2(meta.vaultId, meta.keyId);
  const ciphertext = await aesGcmEncrypt(wrappingKey, iv, vaultKey, aad);
  return {
    version: VAULT_KEY_WRAP_VERSION_V2,
    vaultId: meta.vaultId,
    keyId: meta.keyId,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations,
      saltB64: bytesToBase64(salt),
    },
    wrap: {
      ivB64: bytesToBase64(iv),
      ciphertextB64: bytesToBase64(ciphertext),
    },
    createdAt: new Date().toISOString(),
    acknowledgedLockout: true,
  };
}

export async function unwrapVaultKey(
  record: WrappedVaultKeyRecord,
  passphrase: string,
): Promise<Uint8Array> {
  if (
    record.version !== VAULT_KEY_WRAP_VERSION_V1 &&
    record.version !== VAULT_KEY_WRAP_VERSION_V2
  ) {
    throw new Error("unsupported_wrap_version");
  }
  if (record.kdf.name !== "PBKDF2" || record.kdf.hash !== "SHA-256") {
    throw new Error("unsupported_kdf");
  }
  assertKdfIterationsAllowed(record.kdf.iterations);
  const salt = base64ToBytes(record.kdf.saltB64);
  const iv = base64ToBytes(record.wrap.ivB64);
  if (iv.length !== AES_GCM_IV_BYTES) {
    throw new Error("invalid_wrap_iv");
  }
  const wrappingKey = await deriveAesKeyFromPassphrase(passphrase, salt, record.kdf.iterations);
  const aad =
    record.version === VAULT_KEY_WRAP_VERSION_V2
      ? wrapAadV2(record.vaultId, record.keyId)
      : undefined;
  try {
    const plaintext = await aesGcmDecrypt(
      wrappingKey,
      iv,
      base64ToBytes(record.wrap.ciphertextB64),
      aad,
    );
    if (plaintext.length !== VAULT_KEY_BYTES) {
      throw new Error("vault_key_invalid_length");
    }
    return plaintext;
  } catch {
    throw new Error("vault_passphrase_incorrect");
  }
}

export function wrappedVaultKeyNeedsUpgrade(record: WrappedVaultKeyRecord): boolean {
  if (record.version === VAULT_KEY_WRAP_VERSION_V1) {
    return true;
  }
  return record.kdf.iterations < getPbkdf2IterationsForWrap();
}

export async function importVaultAesKey(vaultKey: Uint8Array): Promise<CryptoKey> {
  if (vaultKey.length !== VAULT_KEY_BYTES) {
    throw new Error("vault_key_invalid_length");
  }
  return importRawAesGcmKey(vaultKey);
}

export function parseWrappedVaultKeyRecord(raw: string): WrappedVaultKeyRecord | null {
  try {
    const parsed = JSON.parse(raw) as WrappedVaultKeyRecord;
    if (
      (parsed.version !== VAULT_KEY_WRAP_VERSION_V1 &&
        parsed.version !== VAULT_KEY_WRAP_VERSION_V2) ||
      typeof parsed.vaultId !== "string" ||
      typeof parsed.keyId !== "string" ||
      parsed.acknowledgedLockout !== true
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}