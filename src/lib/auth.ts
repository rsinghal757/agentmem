import { getIdentityProvider } from "@/lib/identity/identity";
import { ensureAcceptanceE2EBootstrapped } from "@/lib/acceptance/bootstrap";

/** Require an authenticated user id (Clerk, or acceptance E2E header), or null. */
export async function requireUserId() {
  ensureAcceptanceE2EBootstrapped();
  return getIdentityProvider().resolveUserId();
}