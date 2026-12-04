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