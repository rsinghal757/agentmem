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

/** sessionStorage key set only when the user explicitly starts a sign-out. */
export const EXPLICIT_SIGN_OUT_INTENT_KEY = "agentmem:explicit-sign-out";

/** Query param on Clerk's afterSignOutUrl; only reached after a user-initiated sign-out. */
export const EXPLICIT_SIGN_OUT_PARAM = "agentmem_signed_out";

/** Where Clerk sends the user after an explicit sign-out (passive expiry never lands here). */
export const AFTER_SIGN_OUT_URL = `/?${EXPLICIT_SIGN_OUT_PARAM}=1`;

export function markExplicitSignOutIntent(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.setItem(EXPLICIT_SIGN_OUT_INTENT_KEY, "1");
  } catch {
    // Ignore.
  }
}

export function hasExplicitSignOutIntent(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.sessionStorage.getItem(EXPLICIT_SIGN_OUT_INTENT_KEY) === "1";
  } catch {
    return false;
  }
}

export function clearExplicitSignOutIntent(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.removeItem(EXPLICIT_SIGN_OUT_INTENT_KEY);
  } catch {
    // Ignore.
  }
}

export type OfflineVaultUserClearInput = {
  isAuthLoaded: boolean;
  isSignedIn: boolean;
  /** True only when the user explicitly started a sign-out (see markExplicitSignOutIntent). */
  explicitSignOutIntent: boolean;
};

/**
 * Clear the remembered offline vault id only for an explicit, user-initiated
 * sign-out. A passive signed-out state (expired session or cookie, offline
 * restart) preserves both the id and the local notes so offline use keeps working.
 */
export function shouldClearRememberedVaultUserOnExplicitSignOut(
  input: OfflineVaultUserClearInput,
): boolean {
  if (!input.isAuthLoaded || input.isSignedIn) {
    return false;
  }
  return input.explicitSignOutIntent;
}
