/** Thrown when applying a synced revision would overwrite another live note at the path. */
export class VaultSyncPathCollisionError extends Error {
  constructor(
    public readonly path: string,
    public readonly revisionNoteId: string,
    public readonly occupyingNoteId: string,
  ) {
    super(
      `Cannot apply sync revision for note ${revisionNoteId} at path "${path}": path is owned by note ${occupyingNoteId}`,
    );
    this.name = "VaultSyncPathCollisionError";
  }
}

/** Thrown when restoring would overwrite a different live note at the target path. */
export class VaultRestorePathConflictError extends Error {
  constructor(
    public readonly path: string,
    public readonly restoringNoteId: string,
    public readonly occupyingNoteId: string,
  ) {
    super(
      `Cannot restore note ${restoringNoteId} to path "${path}": path is owned by note ${occupyingNoteId}`,
    );
    this.name = "VaultRestorePathConflictError";
  }
}

/** Thrown when vault persistence (e.g. PostgreSQL) is unavailable. */
export class VaultPersistenceUnavailableError extends Error {
  constructor(
    message = "Vault persistence is not configured (DATABASE_URL missing)",
  ) {
    super(message);
    this.name = "VaultPersistenceUnavailableError";
  }
}

/**
 * Thrown when a note path has no blob. Distinct from an existing note whose
 * content is the empty string `""`.
 */
export class VaultFileNotFoundError extends Error {
  constructor(public readonly path: string) {
    super("File not found");
    this.name = "VaultFileNotFoundError";
  }
}