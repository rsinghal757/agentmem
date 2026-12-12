/**
 * Stable fingerprint of canonical vault note markdown for index CAS.
 *
 * Uses FNV-1a 32-bit so the same helper runs in Bun tests and the browser
 * (IndexedDB import/search path). Do not call `Bun.hash` here — it is not
 * available in the client bundle and breaks Obsidian ZIP import.
 */
export function hashVaultNoteContent(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
