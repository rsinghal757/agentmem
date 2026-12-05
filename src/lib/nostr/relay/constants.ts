/** NIP-78 application-specific immutable revision events. */
export const OXMEM_KIND_REVISION = 78;

export const OXMEM_APP_IDENTIFIER = "0xmem";

export const OXMEM_PAYLOAD_SCHEMA_VERSION = 1;

export const OXMEM_TAG_VAULT = "k";

export const OXMEM_TAG_NOTE = "n";

export const OXMEM_TAG_REVISION = "r";

/** Opaque `d` tag value prefix for revision events. */
export function oxmemRevisionDTag(revisionId: string): string {
  return `${OXMEM_APP_IDENTIFIER}:v1:revision:${revisionId}`;
}