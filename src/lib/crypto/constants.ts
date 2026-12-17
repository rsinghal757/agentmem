/** Prefix for vault note ciphertext stored in VaultStorage `content` fields. */
export const VAULT_NOTE_ENVELOPE_PREFIX = "0xmem:enc:v1:";

export const VAULT_NOTE_CIPHER_VERSION_V1 = 1 as const;
export const VAULT_NOTE_CIPHER_VERSION_V2 = 2 as const;
/** New note envelopes use v2 AEAD binding. */
export const VAULT_NOTE_CIPHER_VERSION = VAULT_NOTE_CIPHER_VERSION_V2;

export const VAULT_KEY_WRAP_VERSION_V1 = 1 as const;
export const VAULT_KEY_WRAP_VERSION_V2 = 2 as const;
/** New wrapped vault keys use v2 (AAD binds vaultId + keyId). */
export const VAULT_KEY_WRAP_VERSION = VAULT_KEY_WRAP_VERSION_V2;

/** OWASP 2023+ style default for new wraps. */
export const PBKDF2_ITERATIONS = 600_000;
/** Reject downgraded KDF parameters below this floor on unwrap. */
export const PBKDF2_ITERATIONS_MIN_FLOOR = 100_000;
export const PBKDF2_SALT_BYTES = 16;
export const AES_GCM_IV_BYTES = 12;
export const VAULT_KEY_BYTES = 32;

export const WRAPPED_VAULT_KEY_STORAGE_KEY = "0xmem.vault.wrapped-key";
export const VAULT_ENCRYPTION_ENABLED_KEY = "0xmem.vault.encryption-enabled";
/** Account-scoped marker: note envelope cipher schema finished V1→V2 upgrade. */
export const VAULT_NOTE_CIPHER_SCHEMA_KEY = "0xmem.vault.note-cipher-schema";

let pbkdf2IterationsOverrideForTests: number | null = null;

/** Speed up PBKDF2 in unit tests (`CI=true bun test`). */
export function setPbkdf2IterationsOverrideForTests(iterations: number | null): void {
  pbkdf2IterationsOverrideForTests = iterations;
}

export function getPbkdf2IterationsForWrap(): number {
  return pbkdf2IterationsOverrideForTests ?? PBKDF2_ITERATIONS;
}