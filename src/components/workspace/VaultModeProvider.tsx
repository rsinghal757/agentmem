"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useAuth } from "@clerk/nextjs";
import {
  isLocalVaultFeatureEnabled,
  readVaultPersistenceMode,
  writeVaultPersistenceMode,
  type VaultPersistenceMode,
} from "@/lib/vault/client/mode";

type VaultModeContextValue = {
  mode: VaultPersistenceMode;
  setMode: (mode: VaultPersistenceMode) => void;
  userId: string | null;
  /** SWR cache segment so lists refetch when mode or user changes. */
  vaultCacheKey: string;
};

const VaultModeContext = createContext<VaultModeContextValue | null>(null);

export function VaultModeProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const [mode, setModeState] = useState<VaultPersistenceMode>(() =>
    readVaultPersistenceMode(),
  );

  const setMode = useCallback((next: VaultPersistenceMode) => {
    if (!isLocalVaultFeatureEnabled()) {
      setModeState("hosted");
      return;
    }
    writeVaultPersistenceMode(next);
    setModeState(next);
  }, []);

  const vaultCacheKey = `${mode}:${userId ?? "signed-out"}`;

  const value = useMemo(
    () => ({ mode, setMode, userId: userId ?? null, vaultCacheKey }),
    [mode, setMode, userId, vaultCacheKey],
  );

  return (
    <VaultModeContext.Provider value={value}>{children}</VaultModeContext.Provider>
  );
}

export function useVaultMode(): VaultModeContextValue {
  const ctx = useContext(VaultModeContext);
  if (!ctx) {
    throw new Error("useVaultMode must be used within VaultModeProvider");
  }
  return ctx;
}