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

/** Restore or write would store an envelope encrypted under a different key id. */
export class VaultEncryptedEnvelopeKeyMismatchError extends Error {
  constructor(message = "Revision envelope key id does not match the live note") {
    super(message);
    this.name = "VaultEncryptedEnvelopeKeyMismatchError";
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