/**
 * Pure-ish account-scope transition used by AccountScopeHost.
 * Extracted so consent-gate clear / confirm / cancel can be regression-tested
 * without mounting the full Clerk React tree.
 */

import {
  bindAccountScope,
  clearAccountScope,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import {
  adoptEncryptedLocalGuestVaultOnSignIn,
  EncryptedGuestAdoptionError,
  inspectGuestAdoptionEncryptionNeeds,
} from "@/lib/account/encrypted-guest-adoption";
import {
  beginEncryptedGuestAdoptionPrompt,
  clearEncryptedGuestAdoptionGate,
  getEncryptedGuestAdoptionDecision,
  getPendingEncryptedGuestAdoption,
  peekEncryptedGuestAdoptionDestinationPassphrase,
  peekEncryptedGuestAdoptionPassphrase,
  reportEncryptedGuestAdoptionFailure,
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
import type { VaultStorage } from "@/types/vault";

export type AccountScopeHostSyncDeps = {
  isLoaded: boolean;
  isSignedIn: boolean;
  userId: string | null | undefined;
  getInnerStorage: () => VaultStorage;
  getClientStorage: () => VaultStorage;
  ensureRelaySyncLifecycle?: () => void;
  /**
   * When true (or becomes true after an await), abort without committing scope,
   * remembering a user id, or mutating the consent gate. Used by AccountScopeHost
   * so an in-flight adoption for account A cannot overwrite account B after a
   * Clerk switch tears down the previous effect.
   */
  isCancelled?: () => boolean;
  /** Test seam: override encrypted adopt so failure publishing can be asserted. */
  adoptEncryptedLocalGuestVaultOnSignIn?: typeof adoptEncryptedLocalGuestVaultOnSignIn;
};

/**
 * Run one account-scope reconciliation pass.
 * Returns the effective user id that should be (or already is) bound, or null.
 * Returns null without committing when `isCancelled()` is true after an await.
 */
export async function syncAccountScopeFromAuth(
  deps: AccountScopeHostSyncDeps,
): Promise<string | null> {
  if (!deps.isLoaded) return null;
  const cancelled = () => deps.isCancelled?.() === true;

  const signedIn = deps.isSignedIn === true;
  const userId = deps.userId ?? null;
  const remembered = readOfflineVaultUserId();
  const explicitSignOut = shouldClearRememberedVaultUserOnExplicitSignOut({
    isAuthLoaded: deps.isLoaded,
    isSignedIn: signedIn,
    explicitSignOutIntent: hasExplicitSignOutIntent(),
  });

  if (explicitSignOut) {
    if (cancelled()) return null;
    clearEncryptedGuestAdoptionGate();
    const leaving = remembered ?? getActiveAccountUserId();
    await clearAccountScope({ previousUserId: leaving, reason: "sign_out" });
    return null;
  }

  const effectiveUserId = (signedIn && userId ? userId : null) ?? remembered;
  if (!effectiveUserId) {
    if (getActiveAccountUserId()) {
      if (cancelled()) return null;
      await clearAccountScope({ reason: "sign_out" });
    }
    return null;
  }

  if (
    signedIn &&
    userId &&
    remembered &&
    isLocalGuestUserId(remembered) &&
    remembered !== userId
  ) {
    const adoptionNeeds = await inspectGuestAdoptionEncryptionNeeds({
      guestUserId: remembered,
      clerkUserId: userId,
      storage: deps.getInnerStorage(),
    });
    if (cancelled()) return null;

    if (adoptionNeeds.requiresConsent) {
      const pending = getPendingEncryptedGuestAdoption();
      if (
        !pending ||
        pending.guestUserId !== remembered ||
        pending.clerkUserId !== userId ||
        pending.needsGuestPassphrase !== adoptionNeeds.needsGuestPassphrase ||
        pending.needsDestinationPassphrase !==
          adoptionNeeds.needsDestinationPassphrase
      ) {
        if (cancelled()) return null;
        // beginEncryptedGuestAdoptionPrompt preserves an already-published
        // failure for this guest/clerk pair even when encryption needs change.
        beginEncryptedGuestAdoptionPrompt({
          guestUserId: remembered,
          clerkUserId: userId,
          needsGuestPassphrase: adoptionNeeds.needsGuestPassphrase,
          needsDestinationPassphrase: adoptionNeeds.needsDestinationPassphrase,
        });
      }

      const decision = getEncryptedGuestAdoptionDecision();
      if (!decision) {
        // Stay on guest scope until the user consents or skips.
        if (getActiveAccountUserId() !== remembered) {
          if (cancelled()) return null;
          await bindAccountScope({
            userId: remembered,
            rememberedUserId: remembered,
          });
          if (!cancelled()) {
            deps.ensureRelaySyncLifecycle?.();
          }
        } else if (cancelled()) {
          return null;
        }
        return remembered;
      }

      if (decision === "adopt_encrypted") {
        const passphrase = peekEncryptedGuestAdoptionPassphrase();
        const destinationPassphrase =
          peekEncryptedGuestAdoptionDestinationPassphrase();
        if (
          (adoptionNeeds.needsGuestPassphrase && !passphrase) ||
          (adoptionNeeds.needsDestinationPassphrase && !destinationPassphrase)
        ) {
          if (cancelled()) return null;
          beginEncryptedGuestAdoptionPrompt({
            guestUserId: remembered,
            clerkUserId: userId,
            needsGuestPassphrase: adoptionNeeds.needsGuestPassphrase,
            needsDestinationPassphrase:
              adoptionNeeds.needsDestinationPassphrase,
          });
          return remembered;
        }
        const adoptEncrypted =
          deps.adoptEncryptedLocalGuestVaultOnSignIn ??
          adoptEncryptedLocalGuestVaultOnSignIn;
        try {
          await adoptEncrypted({
            guestUserId: remembered,
            clerkUserId: userId,
            consent: "adopt_encrypted",
            ...(passphrase ? { guestPassphrase: passphrase } : {}),
            ...(destinationPassphrase
              ? { destinationPassphrase }
              : {}),
            storage: deps.getClientStorage(),
          });
          if (cancelled()) return null;
        } catch (error) {
          if (cancelled()) return null;
          // Abort without switching — keep guest bound and surface the failure
          // (including rollback_conflict + conflict list) instead of a silent re-prompt.
          if (error instanceof EncryptedGuestAdoptionError) {
            reportEncryptedGuestAdoptionFailure({
              guestUserId: remembered,
              clerkUserId: userId,
              needsGuestPassphrase: adoptionNeeds.needsGuestPassphrase,
              needsDestinationPassphrase:
                adoptionNeeds.needsDestinationPassphrase,
              code: error.code,
              message: error.message,
              rollbackConflicts: error.rollbackConflicts,
            });
          } else {
            reportEncryptedGuestAdoptionFailure({
              guestUserId: remembered,
              clerkUserId: userId,
              needsGuestPassphrase: adoptionNeeds.needsGuestPassphrase,
              needsDestinationPassphrase:
                adoptionNeeds.needsDestinationPassphrase,
              code: "adoption_failed",
              message:
                error instanceof Error ? error.message : "adoption_failed",
            });
          }
          if (getActiveAccountUserId() !== remembered) {
            await bindAccountScope({
              userId: remembered,
              rememberedUserId: remembered,
            });
          }
          return remembered;
        }
      }

      if (cancelled()) return null;
      // decision handled (adopt success or skip): commit clerk remembered id
      // BEFORE clearing the gate so subscriber re-entry does not see the stale
      // guest id and re-prompt / re-bind guest.
      rememberVaultUserId(userId);
      clearEncryptedGuestAdoptionGate();
    } else {
      try {
        await adoptLocalGuestVaultOnSignIn({
          guestUserId: remembered,
          clerkUserId: userId,
          storage: deps.getInnerStorage(),
        });
        if (cancelled()) return null;
      } catch {
        // Plaintext adoption is best-effort; guest rows remain under guest id.
        if (cancelled()) return null;
      }
    }
  }

  if (cancelled()) return null;

  if (signedIn && userId) {
    rememberVaultUserId(userId);
  }

  const bindTarget =
    (signedIn && userId ? userId : null) ?? remembered ?? effectiveUserId;
  await bindAccountScope({
    userId: bindTarget,
    rememberedUserId: readOfflineVaultUserId(),
    reason:
      getActiveAccountUserId() && getActiveAccountUserId() !== bindTarget
        ? "account_switch"
        : "account_switch",
  });
  if (!cancelled()) {
    deps.ensureRelaySyncLifecycle?.();
  }
  return bindTarget;
}
