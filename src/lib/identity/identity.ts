import type { IdentityProvider } from "@/types/identity";
import { isClerkConfigured } from "@/lib/clerk/is-clerk-configured";
import { AccountlessIdentityProvider } from "./accountless-provider";
import { ClerkIdentityProvider } from "./clerk-provider";

let defaultIdentityProvider: IdentityProvider | null = null;

/**
 * Default identity provider.
 * - Clerk when both keys are configured
 * - Accountless local-guest header provider when keys are absent
 * Injectable for tests via {@link setIdentityProvider}.
 */
export function getIdentityProvider(): IdentityProvider {
  if (!defaultIdentityProvider) {
    defaultIdentityProvider = isClerkConfigured()
      ? new ClerkIdentityProvider()
      : new AccountlessIdentityProvider();
  }
  return defaultIdentityProvider;
}

/** Replace the process-wide identity provider (tests only). */
export function setIdentityProvider(provider: IdentityProvider | null): void {
  defaultIdentityProvider = provider;
}