/** Shown when a destructive flow was bound to a captured pubkey that no longer matches storage. */
export const STORED_KEY_CHANGED_IN_OTHER_TAB_MESSAGE =
  "The stored key changed in another tab.";

/** True when a confirmation was opened for `capturedPubkeyHex` but storage no longer matches. */
export function capturedStoredKeyConfirmationInvalid(
  capturedPubkeyHex: string | null,
  currentStoredPubkeyHex: string | null,
): boolean {
  if (!capturedPubkeyHex) return false;
  return currentStoredPubkeyHex !== capturedPubkeyHex;
}