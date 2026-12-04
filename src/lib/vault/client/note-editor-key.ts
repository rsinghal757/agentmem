/** Remount note editor when vault mode or path changes (prevents cross-vault saves). */
export function buildNoteEditorInstanceKey(vaultCacheKey: string, path: string): string {
  return `${vaultCacheKey}:${path}`;
}