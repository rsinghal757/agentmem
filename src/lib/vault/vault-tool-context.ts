/** Runtime options for vault tool executors (not part of model tool input). */
export interface VaultToolExecutorContext {
  embeddingsEnabled?: boolean;
  /**
   * Last known revision ids observed via vault_read in this tool session.
   * Used as a default expectedRevisionId when the model omits one on mutate.
   */
  knownRevisions?: Map<string, string | null>;
}
