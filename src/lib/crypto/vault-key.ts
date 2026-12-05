import { bytesToBase64, base64ToBytes } from "./base64";
import {
  AES_GCM_IV_BYTES,
  PBKDF2_ITERATIONS,
  VAULT_KEY_BYTES,
  VAULT_KEY_WRAP_VERSION,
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

export type WrappedVaultKeyRecordV1 = {
  version: typeof VAULT_KEY_WRAP_VERSION;
  vaultId: string;
  /** Changes on rotation; embedded in note envelope metadata. */
  keyId: string;
  kdf: {
    name: "PBKDF2";
    hash: "SHA-256";
    iterations: number;
    saltB64: string;
  };
  wrap: {
    ivB64: string;
    ciphertextB64: string;
  };
  createdAt: string;
  acknowledgedLockout: boolean;
};

export function generateVaultKeyMaterial(): { vaultKey: Uint8Array; vaultId: string; keyId: string } {
  return {
    vaultKey: randomBytes(VAULT_KEY_BYTES),
    vaultId: crypto.randomUUID(),
    keyId: bytesToBase64(randomBytes(16)).replace(/=/g, "").slice(0, 22),
  };
}

export async function wrapVaultKey(
  vaultKey: Uint8Array,
  passphrase: string,
  meta: { vaultId: string; keyId: string; acknowledgedLockout: boolean },
): Promise<WrappedVaultKeyRecordV1> {
  if (vaultKey.length !== VAULT_KEY_BYTES) {
    throw new Error("vault_key_invalid_length");
  }
  if (!meta.acknowledgedLockout) {
    throw new Error("lockout_acknowledgement_required");
  }
  const salt = newPbkdf2Salt();
  const wrappingKey = await deriveAesKeyFromPassphrase(passphrase, salt);
  const iv = newAesGcmIv();
  const ciphertext = await aesGcmEncrypt(wrappingKey, iv, vaultKey);
  return {
    version: VAULT_KEY_WRAP_VERSION,
    vaultId: meta.vaultId,
    keyId: meta.keyId,
    kdf: {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: PBKDF2_ITERATIONS,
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
  record: WrappedVaultKeyRecordV1,
  passphrase: string,
): Promise<Uint8Array> {
  if (record.version !== VAULT_KEY_WRAP_VERSION) {
    throw new Error("unsupported_wrap_version");
  }
  if (record.kdf.name !== "PBKDF2" || record.kdf.hash !== "SHA-256") {
    throw new Error("unsupported_kdf");
  }
  const salt = base64ToBytes(record.kdf.saltB64);
  const iv = base64ToBytes(record.wrap.ivB64);
  if (iv.length !== AES_GCM_IV_BYTES) {
    throw new Error("invalid_wrap_iv");
  }
  const wrappingKey = await deriveAesKeyFromPassphrase(passphrase, salt, record.kdf.iterations);
  try {
    const plaintext = await aesGcmDecrypt(
      wrappingKey,
      iv,
      base64ToBytes(record.wrap.ciphertextB64),
    );
    if (plaintext.length !== VAULT_KEY_BYTES) {
      throw new Error("vault_key_invalid_length");
    }
    return plaintext;
  } catch {
    throw new Error("vault_passphrase_incorrect");
  }
}

export async function importVaultAesKey(vaultKey: Uint8Array): Promise<CryptoKey> {
  if (vaultKey.length !== VAULT_KEY_BYTES) {
    throw new Error("vault_key_invalid_length");
  }
  return importRawAesGcmKey(vaultKey);
}

export function parseWrappedVaultKeyRecord(raw: string): WrappedVaultKeyRecordV1 | null {
  try {
    const parsed = JSON.parse(raw) as WrappedVaultKeyRecordV1;
    if (
      parsed.version !== VAULT_KEY_WRAP_VERSION ||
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