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
  adoptEncryptedLocalGuestVaultOnSignIn,
  localGuestVaultRequiresEncryptedAdoptionConsent,
} from "@/lib/account/encrypted-guest-adoption";
import {
  beginEncryptedGuestAdoptionPrompt,
  clearEncryptedGuestAdoptionGate,
  getEncryptedGuestAdoptionDecision,
  getPendingEncryptedGuestAdoption,
  peekEncryptedGuestAdoptionPassphrase,
  subscribeEncryptedGuestAdoption,
} from "@/lib/account/guest-adoption-consent";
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
import {
  getClientVaultStorage,
  getInnerClientVaultStorage,
} from "@/lib/vault/client/local-storage";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/**
 * Binds Nostr / vault-key / relay preference storage to the active Clerk user
 * (or the remembered offline / local-guest user). Tears down in-memory secrets
 * on explicit sign-out and on account switch. When signing in after a guest
 * session, adopts guest notes + scoped keys into the Clerk user namespace —
 * encrypted guest vaults require explicit consent and reseal verification.
 */
export function AccountScopeHost() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const signedIn = isSignedIn === true;

  useEffect(() => {
    ensureAccountRuntimeTeardownRegistered();
    if (!isLoaded) return;

    let cancelled = false;

    const run = async () => {
      const remembered = readOfflineVaultUserId();
      const explicitSignOut = shouldClearRememberedVaultUserOnExplicitSignOut({
        isAuthLoaded: isLoaded,
        isSignedIn: signedIn,
        explicitSignOutIntent: hasExplicitSignOutIntent(),
      });

      if (explicitSignOut) {
        clearEncryptedGuestAdoptionGate();
        const leaving = remembered ?? getActiveAccountUserId();
        await clearAccountScope({ previousUserId: leaving, reason: "sign_out" });
        return;
      }

      const effectiveUserId = (signedIn && userId ? userId : null) ?? remembered;
      if (!effectiveUserId) {
        if (getActiveAccountUserId()) {
          await clearAccountScope({ reason: "sign_out" });
        }
        return;
      }

      if (
        signedIn &&
        userId &&
        remembered &&
        isLocalGuestUserId(remembered) &&
        remembered !== userId
      ) {
        const needsEncryptedConsent =
          await localGuestVaultRequiresEncryptedAdoptionConsent({
            guestUserId: remembered,
            storage: getInnerClientVaultStorage(),
          });

        if (needsEncryptedConsent) {
          const pending = getPendingEncryptedGuestAdoption();
          if (
            !pending ||
            pending.guestUserId !== remembered ||
            pending.clerkUserId !== userId
          ) {
            beginEncryptedGuestAdoptionPrompt({
              guestUserId: remembered,
              clerkUserId: userId,
            });
          }

          const decision = getEncryptedGuestAdoptionDecision();
          if (!decision) {
            // Stay on guest scope until the user consents or skips.
            if (getActiveAccountUserId() !== remembered) {
              await bindAccountScope({
                userId: remembered,
                rememberedUserId: remembered,
              });
              ensureClientRelaySyncLifecycle();
            }
            return;
          }

          if (decision === "adopt_encrypted") {
            const passphrase = peekEncryptedGuestAdoptionPassphrase();
            if (!passphrase) {
              beginEncryptedGuestAdoptionPrompt({
                guestUserId: remembered,
                clerkUserId: userId,
              });
              return;
            }
            try {
              await adoptEncryptedLocalGuestVaultOnSignIn({
                guestUserId: remembered,
                clerkUserId: userId,
                consent: "adopt_encrypted",
                guestPassphrase: passphrase,
                storage: getClientVaultStorage(),
              });
            } catch {
              // Abort without switching — keep guest bound and re-prompt.
              clearEncryptedGuestAdoptionGate();
              beginEncryptedGuestAdoptionPrompt({
                guestUserId: remembered,
                clerkUserId: userId,
              });
              if (getActiveAccountUserId() !== remembered) {
                await bindAccountScope({
                  userId: remembered,
                  rememberedUserId: remembered,
                });
              }
              return;
            }
          }
          // decision === "skip" → switch without adopting encrypted guest rows
          clearEncryptedGuestAdoptionGate();
        } else {
          try {
            await adoptLocalGuestVaultOnSignIn({
              guestUserId: remembered,
              clerkUserId: userId,
              storage: getInnerClientVaultStorage(),
            });
          } catch {
            // Plaintext adoption is best-effort; guest rows remain under guest id.
          }
        }
      }

      if (cancelled) return;

      if (signedIn && userId) {
        rememberVaultUserId(userId);
      }

      const bindTarget =
        (signedIn && userId ? userId : null) ?? remembered ?? effectiveUserId;
      await bindAccountScope({
        userId: bindTarget,
        rememberedUserId: remembered,
        reason:
          getActiveAccountUserId() && getActiveAccountUserId() !== bindTarget
            ? "account_switch"
            : "account_switch",
      });
      ensureClientRelaySyncLifecycle();
    };

    void run();
    const unsubscribe = subscribeEncryptedGuestAdoption(() => {
      void run();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isLoaded, signedIn, userId]);

  return null;
}
