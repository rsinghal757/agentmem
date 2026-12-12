"use client";

import { useCallback, useEffect, useState } from "react";
import { ClerkLoaded, ClerkLoading, SignedIn, SignedOut } from "@clerk/nextjs";
import { Landing } from "@/components/workspace/Landing";
import { WorkspaceShell } from "@/components/workspace/WorkspaceShell";
import {
  isAccountlessLocalWorkspaceActive,
  LOCAL_GUEST_WORKSPACE_CHANGED_EVENT,
} from "@/lib/account/local-guest-identity";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";

/**
 * Client workspace chrome: notes rail and agent dock survive navigation.
 * Signed-out users with a local guest (or remembered offline) vault skip Landing.
 * Keyless builds (no Clerk publishable key) use the accountless path only.
 */
export function WorkspaceLayoutClient({
  children,
}: {
  children: React.ReactNode;
}) {
  const [accountlessLocal, setAccountlessLocal] = useState(() =>
    isAccountlessLocalWorkspaceActive(),
  );

  const refreshAccountless = useCallback(() => {
    setAccountlessLocal(isAccountlessLocalWorkspaceActive());
  }, []);

  useEffect(() => {
    window.addEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refreshAccountless);
    window.addEventListener("storage", refreshAccountless);
    return () => {
      window.removeEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refreshAccountless);
      window.removeEventListener("storage", refreshAccountless);
    };
  }, [refreshAccountless]);

  if (!isClerkPublishableKeyConfigured()) {
    return accountlessLocal ? (
      <WorkspaceShell>{children}</WorkspaceShell>
    ) : (
      <Landing onLocalWorkspaceStarted={refreshAccountless} />
    );
  }

  return (
    <>
      <ClerkLoading>
        <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-faint)]">
          Opening your desk…
        </div>
      </ClerkLoading>

      <ClerkLoaded>
        <SignedIn>
          <WorkspaceShell>{children}</WorkspaceShell>
        </SignedIn>
        <SignedOut>
          {accountlessLocal ? (
            <WorkspaceShell>{children}</WorkspaceShell>
          ) : (
            <Landing onLocalWorkspaceStarted={refreshAccountless} />
          )}
        </SignedOut>
      </ClerkLoaded>
    </>
  );
}
