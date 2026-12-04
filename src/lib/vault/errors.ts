/** Thrown when vault persistence (e.g. PostgreSQL) is unavailable. */
export class VaultPersistenceUnavailableError extends Error {
  constructor(
    message = "Vault persistence is not configured (DATABASE_URL missing)",
  ) {
    super(message);
    this.name = "VaultPersistenceUnavailableError";
  }
}