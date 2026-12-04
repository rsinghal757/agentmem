"use client";

import { ClerkLoaded, ClerkLoading, SignedIn, SignedOut } from "@clerk/nextjs";
import { Landing } from "@/components/workspace/Landing";
import { WorkspaceShell } from "@/components/workspace/WorkspaceShell";

/**
 * Client workspace chrome: notes rail and agent dock survive navigation.
 */
export function WorkspaceLayoutClient({
  children,
}: {
  children: React.ReactNode;
}) {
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
          <Landing />
        </SignedOut>
      </ClerkLoaded>
    </>
  );
}