"use client";

import { createContext, useContext } from "react";
import type { VaultPersistenceMode } from "./mode";

export type VaultModeContextValue = {
  mode: VaultPersistenceMode;
  setMode?: (mode: VaultPersistenceMode) => Promise<void>;
  userId: string | null;
  vaultCacheKey: string;
  vaultLockEpoch: number;
};

export const VaultModeContext = createContext<VaultModeContextValue | null>(null);

export function useVaultMode(): VaultModeContextValue {
  const ctx = useContext(VaultModeContext);
  if (!ctx) {
    throw new Error("useVaultMode must be used within a vault mode provider");
  }
  return ctx;
}