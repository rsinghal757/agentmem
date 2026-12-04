export const LAST_VAULT_USER_ID_KEY = "agentmem:last-vault-user-id";

export function rememberVaultUserId(userId: string): void {
  if (typeof window === "undefined" || !userId) {
    return;
  }
  try {
    window.localStorage.setItem(LAST_VAULT_USER_ID_KEY, userId);
  } catch {
    // Ignore quota or privacy mode.
  }
}

export function readOfflineVaultUserId(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage.getItem(LAST_VAULT_USER_ID_KEY);
  } catch {
    return null;
  }
}

export function clearRememberedVaultUserId(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(LAST_VAULT_USER_ID_KEY);
  } catch {
    // Ignore.
  }
}

export type OfflineVaultUserClearInput = {
  isAuthLoaded: boolean;
  isSignedIn: boolean;
  isOnline: boolean;
};

/**
 * Clear remembered offline vault identity when the user is confirmed signed out
 * while online. Preserves identity during Clerk loading and while offline.
 */
export function shouldClearRememberedVaultUserOnAuthState(
  input: OfflineVaultUserClearInput,
): boolean {
  if (!input.isAuthLoaded) {
    return false;
  }
  if (!input.isOnline) {
    return false;
  }
  return !input.isSignedIn;
}