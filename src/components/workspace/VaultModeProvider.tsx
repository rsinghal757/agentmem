"use client";

import {
  useCallback,
  useEffect,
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
import { isAgentChatStreamActive } from "@/lib/agent/agent-chat-stream-lock";
import {
  VaultModeContext,
  type VaultModeContextValue,
} from "@/lib/vault/client/vault-mode-context";
import { useVaultLockEpoch } from "@/lib/vault/client/use-vault-lock-epoch";
import { ensureVaultLockPurgeRegistered } from "@/lib/vault/client/register-vault-lock-purge";
import { getActiveAccountUserId, subscribeActiveAccountUserId } from "@/lib/account/account-scope";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { LOCAL_GUEST_WORKSPACE_CHANGED_EVENT } from "@/lib/account/local-guest-identity";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";

ensureVaultLockPurgeRegistered();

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

function useScopedUserIdState() {
  const [scopedUserId, setScopedUserId] = useState<string | null>(
    () => getActiveAccountUserId() ?? readOfflineVaultUserId(),
  );

  useEffect(() => {
    const refresh = () =>
      setScopedUserId(getActiveAccountUserId() ?? readOfflineVaultUserId());
    const unsubscribe = subscribeActiveAccountUserId(() => refresh());
    window.addEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refresh);
    return () => {
      unsubscribe();
      window.removeEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, refresh);
    };
  }, []);

  return scopedUserId;
}

function KeylessVaultModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<VaultPersistenceMode>(() =>
    readVaultPersistenceMode(),
  );
  const scopedUserId = useScopedUserIdState();
  const effectiveUserId = scopedUserId;

  const setMode = useCallback(async (next: VaultPersistenceMode) => {
    if (!isLocalVaultFeatureEnabled()) {
      setModeState("hosted");
      return;
    }
    if (next === mode) {
      return;
    }
    if (next === "hosted") {
      window.alert("Sign in to use the hosted vault. Your local notes stay on this device.");
      return;
    }
    if (isAgentChatStreamActive()) {
      window.alert(
        "Wait for the agent to finish its current response before switching vault mode.",
      );
      return;
    }
    const canSwitch = await resolveEditGuardBeforeVaultChange();
    if (!canSwitch) {
      return;
    }
    writeVaultPersistenceMode(next);
    setModeState(next);
  }, [mode]);

  const lockEpoch = useVaultLockEpoch();
  const vaultCacheKey = `${mode}:${effectiveUserId ?? "signed-out"}:lk${lockEpoch}`;

  const value = useMemo<VaultModeContextValue>(
    () => ({
      mode,
      setMode,
      userId: effectiveUserId,
      vaultCacheKey,
      vaultLockEpoch: lockEpoch,
    }),
    [mode, setMode, effectiveUserId, vaultCacheKey, lockEpoch],
  );

  return (
    <VaultModeContext.Provider value={value}>{children}</VaultModeContext.Provider>
  );
}

function ClerkBackedVaultModeProvider({ children }: { children: ReactNode }) {
  const { userId: clerkUserId, isSignedIn } = useAuth();
  const [mode, setModeState] = useState<VaultPersistenceMode>(() =>
    readVaultPersistenceMode(),
  );
  const scopedUserId = useScopedUserIdState();
  const effectiveUserId = clerkUserId ?? scopedUserId;

  const setMode = useCallback(async (next: VaultPersistenceMode) => {
    if (!isLocalVaultFeatureEnabled()) {
      setModeState("hosted");
      return;
    }
    if (next === mode) {
      return;
    }
    if (next === "hosted" && isSignedIn !== true) {
      window.alert("Sign in to use the hosted vault. Your local notes stay on this device.");
      return;
    }
    if (isAgentChatStreamActive()) {
      window.alert(
        "Wait for the agent to finish its current response before switching vault mode.",
      );
      return;
    }
    const canSwitch = await resolveEditGuardBeforeVaultChange();
    if (!canSwitch) {
      return;
    }
    writeVaultPersistenceMode(next);
    setModeState(next);
  }, [isSignedIn, mode]);

  const lockEpoch = useVaultLockEpoch();
  const vaultCacheKey = `${mode}:${effectiveUserId ?? "signed-out"}:lk${lockEpoch}`;

  const value = useMemo<VaultModeContextValue>(
    () => ({
      mode,
      setMode,
      userId: effectiveUserId,
      vaultCacheKey,
      vaultLockEpoch: lockEpoch,
    }),
    [mode, setMode, effectiveUserId, vaultCacheKey, lockEpoch],
  );

  return (
    <VaultModeContext.Provider value={value}>{children}</VaultModeContext.Provider>
  );
}

export function VaultModeProvider({ children }: { children: ReactNode }) {
  if (!isClerkPublishableKeyConfigured()) {
    return <KeylessVaultModeProvider>{children}</KeylessVaultModeProvider>;
  }
  return <ClerkBackedVaultModeProvider>{children}</ClerkBackedVaultModeProvider>;
}

export { useVaultMode } from "@/lib/vault/client/vault-mode-context";
