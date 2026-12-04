"use client";

import { useEffect, useMemo, type ReactNode } from "react";
import {
  isLocalVaultFeatureEnabled,
  writeVaultPersistenceMode,
} from "@/lib/vault/client/mode";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import {
  VaultModeContext,
  type VaultModeContextValue,
} from "@/lib/vault/client/vault-mode-context";
import { useVaultLockEpoch } from "@/lib/vault/client/use-vault-lock-epoch";

/**
 * Offline shell: always local vault, user id from last signed-in session (no network).
 */
export function OfflineVaultModeProvider({ children }: { children: ReactNode }) {
  const userId = readOfflineVaultUserId();

  useEffect(() => {
    if (isLocalVaultFeatureEnabled()) {
      writeVaultPersistenceMode("local");
    }
  }, []);

  const lockEpoch = useVaultLockEpoch();
  const vaultCacheKey = `local:${userId ?? "signed-out"}:lk${lockEpoch}`;

  const value = useMemo<VaultModeContextValue>(
    () => ({
      mode: "local",
      userId,
      vaultCacheKey,
      vaultLockEpoch: lockEpoch,
    }),
    [userId, vaultCacheKey, lockEpoch],
  );

  return (
    <VaultModeContext.Provider value={value}>{children}</VaultModeContext.Provider>
  );
}