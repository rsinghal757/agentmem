"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect } from "react";
import { clearOfflineVaultIdentityOnSignOut } from "@/lib/vault/client/clear-offline-vault-identity";
import {
  shouldClearRememberedVaultUserOnAuthState,
} from "@/lib/vault/client/offline-vault-user";

function maybeClearOfflineIdentity(isAuthLoaded: boolean, isSignedIn: boolean) {
  const isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
  if (
    !shouldClearRememberedVaultUserOnAuthState({
      isAuthLoaded,
      isSignedIn,
      isOnline,
    })
  ) {
    return;
  }
  void clearOfflineVaultIdentityOnSignOut();
}

/** Clears remembered offline vault identity on confirmed sign-out while online. */
export function OfflineVaultUserLifecycle() {
  const { isLoaded, isSignedIn } = useAuth();
  const signedIn = isSignedIn === true;

  useEffect(() => {
    maybeClearOfflineIdentity(isLoaded, signedIn);
  }, [isLoaded, signedIn]);

  useEffect(() => {
    const onOnline = () => {
      maybeClearOfflineIdentity(isLoaded, signedIn);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [isLoaded, signedIn]);

  return null;
}