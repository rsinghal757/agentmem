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

  const value = useMemo<VaultModeContextValue>(
    () => ({
      mode: "local",
      userId,
      vaultCacheKey: `local:${userId ?? "signed-out"}`,
    }),
    [userId],
  );

  return (
    <VaultModeContext.Provider value={value}>{children}</VaultModeContext.Provider>
  );
}