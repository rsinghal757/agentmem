"use client";

import { useMemo } from "react";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { useVaultLockEpoch } from "./use-vault-lock-epoch";

/** Re-renders when the vault session locks/unlocks (including cross-tab sync). */
export function useVaultSessionUnlocked(): boolean {
  const session = getVaultKeySession();
  const lockEpoch = useVaultLockEpoch();
  return useMemo(() => session.isUnlocked(), [session, lockEpoch]);
}