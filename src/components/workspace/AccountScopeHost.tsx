"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect } from "react";
import {
  bindAccountScope,
  clearAccountScope,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import {
  hasExplicitSignOutIntent,
  readOfflineVaultUserId,
  rememberVaultUserId,
  shouldClearRememberedVaultUserOnExplicitSignOut,
} from "@/lib/vault/client/offline-vault-user";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/**
 * Binds Nostr / vault-key / relay preference storage to the active Clerk user
 * (or the remembered offline user). Tears down in-memory secrets on explicit
 * sign-out and on account switch.
 */
export function AccountScopeHost() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const signedIn = isSignedIn === true;

  useEffect(() => {
    ensureAccountRuntimeTeardownRegistered();
    if (!isLoaded) return;

    const remembered = readOfflineVaultUserId();
    const explicitSignOut = shouldClearRememberedVaultUserOnExplicitSignOut({
      isAuthLoaded: isLoaded,
      isSignedIn: signedIn,
      explicitSignOutIntent: hasExplicitSignOutIntent(),
    });

    if (explicitSignOut) {
      const leaving = remembered ?? getActiveAccountUserId();
      void clearAccountScope({ previousUserId: leaving, reason: "sign_out" });
      return;
    }

    const effectiveUserId = (signedIn && userId ? userId : null) ?? remembered;
    if (!effectiveUserId) {
      if (getActiveAccountUserId()) {
        void clearAccountScope({ reason: "sign_out" });
      }
      return;
    }

    if (signedIn && userId) {
      rememberVaultUserId(userId);
    }

    void bindAccountScope({
      userId: effectiveUserId,
      // Pass remembered as-is (may be null). Never fall back to the new userId —
      // that would let the first signer after upgrade inherit orphaned unscoped keys.
      rememberedUserId: remembered,
      reason:
        getActiveAccountUserId() && getActiveAccountUserId() !== effectiveUserId
          ? "account_switch"
          : "account_switch",
    }).then(() => {
      // Teardown stops relay timers; restart them for the newly bound account.
      ensureClientRelaySyncLifecycle();
    });
  }, [isLoaded, signedIn, userId]);

  return null;
}
