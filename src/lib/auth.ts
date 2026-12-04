import { getIdentityProvider } from "@/lib/identity/identity";

/** Require an authenticated Clerk user id, or null when unauthenticated. */
export async function requireUserId() {
  return getIdentityProvider().resolveUserId();
}