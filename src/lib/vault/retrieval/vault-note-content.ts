/** True when storage has no note blob (missing row); false for empty markdown. */
export function isVaultNoteContentMissing(content: string | null): content is null {
  return content === null;
}

/** Hosted index backfill is incomplete only while `search_body` was never derived. */
export function isVaultSearchBodyBackfillMissing(searchBody: string | null | undefined): boolean {
  return searchBody === null || searchBody === undefined;
}