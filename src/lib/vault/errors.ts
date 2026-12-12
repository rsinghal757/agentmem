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

/**
 * Thrown when a create-only write targets a path that already has a live note.
 * Existing content is left untouched — never overwritten.
 */
export class VaultNoteAlreadyExistsError extends Error {
  readonly code = "already_exists" as const;
  readonly errorCode = "NOTE_ALREADY_EXISTS" as const;

  constructor(public readonly path: string) {
    super(`Note already exists at path "${path}"`);
    this.name = "VaultNoteAlreadyExistsError";
  }
}

/**
 * Thrown when a mutation's expectedRevisionId does not match the live head.
 * Divergent content is preserved (orphan branch and/or conflict sibling path)
 * before this error is raised — never silent data loss.
 */
export class VaultRevisionConflictError extends Error {
  constructor(
    public readonly path: string,
    public readonly expectedRevisionId: string | null,
    public readonly actualRevisionId: string | null,
    public readonly preservation: {
      orphanRevisionId?: string;
      conflictPath?: string;
    } = {},
  ) {
    const preserved =
      preservation.orphanRevisionId || preservation.conflictPath
        ? ` preserved=${preservation.orphanRevisionId ?? preservation.conflictPath}`
        : "";
    super(
      `vault_revision_conflict path="${path}" expected=${expectedRevisionId ?? "null"} actual=${actualRevisionId ?? "null"}${preserved}`,
    );
    this.name = "VaultRevisionConflictError";
  }
}