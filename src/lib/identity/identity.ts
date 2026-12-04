import type { IdentityProvider } from "@/types/identity";
import { ClerkIdentityProvider } from "./clerk-provider";

let defaultIdentityProvider: IdentityProvider | null = null;

/** Default identity provider (Clerk). Injectable for tests via {@link setIdentityProvider}. */
export function getIdentityProvider(): IdentityProvider {
  if (!defaultIdentityProvider) {
    defaultIdentityProvider = new ClerkIdentityProvider();
  }
  return defaultIdentityProvider;
}

/** Replace the process-wide identity provider (tests only). */
export function setIdentityProvider(provider: IdentityProvider | null): void {
  defaultIdentityProvider = provider;
}