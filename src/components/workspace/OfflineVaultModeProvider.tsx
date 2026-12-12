"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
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
import { LOCAL_GUEST_WORKSPACE_CHANGED_EVENT } from "@/lib/account/local-guest-identity";
import { subscribeActiveAccountUserId } from "@/lib/account/account-scope";

/**
 * Offline shell: always local vault, user id from guest / remembered offline session.
 */
export function OfflineVaultModeProvider({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(() => readOfflineVaultUserId());

  useEffect(() => {
    if (isLocalVaultFeatureEnabled()) {
      writeVaultPersistenceMode("local");
    }
  }, []);

  useEffect(() => {
    const refresh = () => setUserId(readOfflineVaultUserId());
    const unsubscribe = subscribeActiveAccountUserId(() => refresh());
    window.addEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refresh);
    return () => {
      unsubscribe();
      window.removeEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refresh);
    };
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
