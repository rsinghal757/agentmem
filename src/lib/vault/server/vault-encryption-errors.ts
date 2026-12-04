/** Hosted mutation attempted with plaintext while ciphertext policy is active. */
export class HostedPlaintextVaultWriteError extends Error {
  constructor(message = "Encrypted envelope required for this vault") {
    super(message);
    this.name = "HostedPlaintextVaultWriteError";
  }
}

/** Server-side code cannot read or mutate encrypted note bodies. */
export class VaultServerEncryptedNoteError extends Error {
  constructor(
    message = "encrypted; unavailable to server agent",
  ) {
    super(message);
    this.name = "VaultServerEncryptedNoteError";
  }
}

/** Plaintext write would corrupt an existing encrypted envelope. */
export class VaultEncryptedPlaintextOverwriteError extends Error {
  constructor(
    message = "Cannot overwrite encrypted note with plaintext",
  ) {
    super(message);
    this.name = "VaultEncryptedPlaintextOverwriteError";
  }
}