/** Stable fingerprint of canonical vault note markdown for index CAS. */
export function hashVaultNoteContent(content: string): string {
  return Bun.hash(content).toString(16);
}