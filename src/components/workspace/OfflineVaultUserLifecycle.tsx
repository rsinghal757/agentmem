"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect } from "react";
import { clearOfflineVaultIdentityOnSignOut } from "@/lib/vault/client/clear-offline-vault-identity";
import {
  clearExplicitSignOutIntent,
  EXPLICIT_SIGN_OUT_PARAM,
  hasExplicitSignOutIntent,
  markExplicitSignOutIntent,
  shouldClearRememberedVaultUserOnExplicitSignOut,
} from "@/lib/vault/client/offline-vault-user";

/** Turn Clerk's post-sign-out redirect marker into a sessionStorage intent, then strip it. */
function captureSignOutIntentFromUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(EXPLICIT_SIGN_OUT_PARAM)) {
    return;
  }
  markExplicitSignOutIntent();
  url.searchParams.delete(EXPLICIT_SIGN_OUT_PARAM);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

/**
 * Forgets the remembered offline vault user id only after an explicit,
 * user-initiated sign-out. Passive signed-out states (expired session, offline)
 * keep the id and local notes so offline use keeps working. Notes are never
 * deleted here.
 */
export function OfflineVaultUserLifecycle() {
  const { isLoaded, isSignedIn } = useAuth();
  const signedIn = isSignedIn === true;

  useEffect(() => {
    captureSignOutIntentFromUrl();
    if (
      !shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: isLoaded,
        isSignedIn: signedIn,
        explicitSignOutIntent: hasExplicitSignOutIntent(),
      })
    ) {
      return;
    }
    clearOfflineVaultIdentityOnSignOut();
    clearExplicitSignOutIntent();
  }, [isLoaded, signedIn]);

  return null;
}
