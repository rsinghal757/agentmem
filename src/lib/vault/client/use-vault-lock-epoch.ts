"use client";

import { useEffect, useState } from "react";
import {
  getVaultLockEpoch,
  subscribeVaultSessionLocked,
  syncVaultLockEpochFromStorage,
  VAULT_LOCK_EPOCH_STORAGE_KEY,
  VAULT_SESSION_LOCKED_EVENT,
} from "@/lib/crypto/vault-session-lock";

/** Bumps when the vault session locks so SWR cache keys and editors remount. */
export function useVaultLockEpoch(): number {
  const [epoch, setEpoch] = useState(() => getVaultLockEpoch());

  useEffect(() => {
    const apply = (next: number) => setEpoch(next);
    const unsubscribe = subscribeVaultSessionLocked(apply);
    const onEvent = () => apply(getVaultLockEpoch());
    const onStorage = (event: StorageEvent) => {
      if (event.key === VAULT_LOCK_EPOCH_STORAGE_KEY) {
        syncVaultLockEpochFromStorage();
        apply(getVaultLockEpoch());
      }
    };
    globalThis.addEventListener(VAULT_SESSION_LOCKED_EVENT, onEvent);
    globalThis.addEventListener("storage", onStorage);
    return () => {
      unsubscribe();
      globalThis.removeEventListener(VAULT_SESSION_LOCKED_EVENT, onEvent);
      globalThis.removeEventListener("storage", onStorage);
    };
  }, []);

  return epoch;
}