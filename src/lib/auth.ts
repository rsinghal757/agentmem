import { getIdentityProvider } from "@/lib/identity/identity";
import { ensureAcceptanceE2EBootstrapped } from "@/lib/acceptance/bootstrap";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";

/** Require an authenticated user id (Clerk, or acceptance E2E header), or null. */
export async function requireUserId() {
  ensureAcceptanceE2EBootstrapped();
  return getIdentityProvider().resolveUserId();
}

/**
 * Hosted vault / storage APIs only: Clerk session or gated acceptance identity.
 * Rejects accountless `local-guest:…` ids (client-chosen partition keys are not
 * hosted auth). Acceptance `acceptance:…` remains allowed only when
 * {@link ensureAcceptanceE2EBootstrapped} installed the gated provider.
 */
export async function requireHostedUserId(): Promise<string | null> {
  const userId = await requireUserId();
  if (!userId) return null;
  if (userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)) {
    return null;
  }
  return userId;
}