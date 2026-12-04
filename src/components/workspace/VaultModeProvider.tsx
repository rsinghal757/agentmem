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
import { getVaultEditGuard } from "@/lib/vault/client/vault-edit-guard";

type VaultModeContextValue = {
  mode: VaultPersistenceMode;
  setMode: (mode: VaultPersistenceMode) => Promise<void>;
  userId: string | null;
  /** SWR cache segment so lists refetch when mode or user changes. */
  vaultCacheKey: string;
};

const VaultModeContext = createContext<VaultModeContextValue | null>(null);

async function resolveEditGuardBeforeVaultChange(): Promise<boolean> {
  const guard = getVaultEditGuard();
  if (!guard?.hasUnsavedEdits()) {
    guard?.discardEdits();
    return true;
  }

  const saveFirst = window.confirm(
    "You have unsaved edits in this note. Save them to the vault you started editing in before switching?",
  );

  if (saveFirst) {
    const saved = await guard.saveToBoundVault();
    if (!saved) {
      return false;
    }
    guard.discardEdits();
    return true;
  }

  guard.discardEdits();
  return true;
}

export function VaultModeProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const [mode, setModeState] = useState<VaultPersistenceMode>(() =>
    readVaultPersistenceMode(),
  );

  const setMode = useCallback(async (next: VaultPersistenceMode) => {
    if (!isLocalVaultFeatureEnabled()) {
      setModeState("hosted");
      return;
    }
    if (next === mode) {
      return;
    }
    const canSwitch = await resolveEditGuardBeforeVaultChange();
    if (!canSwitch) {
      return;
    }
    writeVaultPersistenceMode(next);
    setModeState(next);
  }, [mode]);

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