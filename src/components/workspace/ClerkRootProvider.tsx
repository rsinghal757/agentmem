"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { AccountScopeHost } from "@/components/workspace/AccountScopeHost";
import { EncryptedGuestAdoptionPrompt } from "@/components/workspace/EncryptedGuestAdoptionPrompt";
import { OfflineVaultUserLifecycle } from "@/components/workspace/OfflineVaultUserLifecycle";
import { AFTER_SIGN_OUT_URL } from "@/lib/vault/client/offline-vault-user";

/**
 * Wraps children with Clerk only when a publishable key exists so `next build`
 * can prerender static routes (e.g. `/_not-found`) without Clerk secrets.
 */
export function ClerkRootProvider({ children }: { children: React.ReactNode }) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

  if (!publishableKey) {
    return <>{children}</>;
  }

  return (
    <ClerkProvider publishableKey={publishableKey} afterSignOutUrl={AFTER_SIGN_OUT_URL}>
      <AccountScopeHost />
      <EncryptedGuestAdoptionPrompt />
      <OfflineVaultUserLifecycle />
      {children}
    </ClerkProvider>
  );
}