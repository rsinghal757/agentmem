/** Maximum markdown files in a single import archive or folder pick. */
export const VAULT_IMPORT_MAX_FILES = 5_000;

/** Maximum total uncompressed bytes across all import entries. */
export const VAULT_IMPORT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;

/** Maximum size of a single imported markdown file. */
export const VAULT_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Obsidian-compatible export manifest inside the ZIP root. */
export const AGENTMEM_EXPORT_MANIFEST_PATH = ".agentmem/manifest.json";

export const AGENTMEM_EXPORT_SCHEMA_VERSION = 1;