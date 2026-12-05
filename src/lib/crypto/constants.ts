/** Prefix for vault note ciphertext stored in VaultStorage `content` fields. */
export const VAULT_NOTE_ENVELOPE_PREFIX = "0xmem:enc:v1:";

export const VAULT_KEY_WRAP_VERSION = 1 as const;
export const VAULT_NOTE_CIPHER_VERSION = 1 as const;

export const PBKDF2_ITERATIONS = 310_000;
export const PBKDF2_SALT_BYTES = 16;
export const AES_GCM_IV_BYTES = 12;
export const VAULT_KEY_BYTES = 32;

export const WRAPPED_VAULT_KEY_STORAGE_KEY = "0xmem.vault.wrapped-key";
export const VAULT_ENCRYPTION_ENABLED_KEY = "0xmem.vault.encryption-enabled";