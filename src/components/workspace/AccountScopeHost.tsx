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
  adoptLocalGuestVaultOnSignIn,
  isLocalGuestUserId,
} from "@/lib/account/local-guest-identity";
import {
  hasExplicitSignOutIntent,
  readOfflineVaultUserId,
  rememberVaultUserId,
  shouldClearRememberedVaultUserOnExplicitSignOut,
} from "@/lib/vault/client/offline-vault-user";
import { getInnerClientVaultStorage } from "@/lib/vault/client/local-storage";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/**
 * Binds Nostr / vault-key / relay preference storage to the active Clerk user
 * (or the remembered offline / local-guest user). Tears down in-memory secrets
 * on explicit sign-out and on account switch. When signing in after a guest
 * session, adopts guest notes + scoped keys into the Clerk user namespace.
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

    void (async () => {
      if (
        signedIn &&
        userId &&
        remembered &&
        isLocalGuestUserId(remembered) &&
        remembered !== userId
      ) {
        try {
          await adoptLocalGuestVaultOnSignIn({
            guestUserId: remembered,
            clerkUserId: userId,
            storage: getInnerClientVaultStorage(),
          });
        } catch {
          // Adoption is best-effort; guest rows remain readable under guest id.
        }
      }

      if (signedIn && userId) {
        rememberVaultUserId(userId);
      }

      await bindAccountScope({
        userId: effectiveUserId,
        // Pass pre-adoption remembered as-is for legacy key migration rules.
        rememberedUserId: remembered,
        reason:
          getActiveAccountUserId() && getActiveAccountUserId() !== effectiveUserId
            ? "account_switch"
            : "account_switch",
      });
      ensureClientRelaySyncLifecycle();
    })();
  }, [isLoaded, signedIn, userId]);

  return null;
}
