/** Thrown when chat persistence (e.g. PostgreSQL) is unavailable. */
export class ChatPersistenceUnavailableError extends Error {
  constructor(
    message = "Chat persistence is not configured (DATABASE_URL missing)",
  ) {
    super(message);
    this.name = "ChatPersistenceUnavailableError";
  }
}

export function isChatPersistenceUnavailable(error: unknown): boolean {
  return error instanceof ChatPersistenceUnavailableError;
}