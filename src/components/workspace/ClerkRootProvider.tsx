"use client";

import { ClerkProvider } from "@clerk/nextjs";
import { OfflineVaultUserLifecycle } from "@/components/workspace/OfflineVaultUserLifecycle";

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
    <ClerkProvider publishableKey={publishableKey}>
      <OfflineVaultUserLifecycle />
      {children}
    </ClerkProvider>
  );
}