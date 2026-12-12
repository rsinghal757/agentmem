/** True when a Clerk publishable key is present (client + server). */
export function isClerkPublishableKeyConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim());
}

/** True when Clerk secret key is present (server middleware / auth). */
export function isClerkSecretKeyConfigured(): boolean {
  return Boolean(process.env.CLERK_SECRET_KEY?.trim());
}

/** True when both Clerk keys needed for full hosted auth are present. */
export function isClerkConfigured(): boolean {
  return isClerkPublishableKeyConfigured() && isClerkSecretKeyConfigured();
}
