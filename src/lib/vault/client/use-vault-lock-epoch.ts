"use client";

import { useEffect, useState } from "react";
import {
  getVaultLockEpoch,
  subscribeVaultSessionLocked,
  VAULT_LOCK_EPOCH_STORAGE_KEY,
  VAULT_SESSION_LOCKED_EVENT,
} from "@/lib/crypto/vault-session-lock";
import {
  handleVaultLockEpochStorageEvent,
  handleVaultSessionSyncStorageValue,
  VAULT_SESSION_SYNC_STORAGE_KEY,
} from "@/lib/crypto/vault-session-sync";
import {
  handleVaultMutationSyncStorageValue,
  VAULT_MUTATION_SYNC_STORAGE_KEY,
} from "@/lib/crypto/vault-volatile-search-sync";

/** Bumps when the vault session locks so SWR cache keys and editors remount. */
export function useVaultLockEpoch(): number {
  const [epoch, setEpoch] = useState(() => getVaultLockEpoch());

  useEffect(() => {
    const apply = (next: number) => setEpoch(next);
    const unsubscribe = subscribeVaultSessionLocked(apply);
    const onEvent = () => apply(getVaultLockEpoch());
    const onStorage = (event: StorageEvent) => {
      if (event.key === VAULT_LOCK_EPOCH_STORAGE_KEY) {
        handleVaultLockEpochStorageEvent();
        apply(getVaultLockEpoch());
      }
      if (event.key === VAULT_SESSION_SYNC_STORAGE_KEY) {
        handleVaultSessionSyncStorageValue(event.newValue);
        apply(getVaultLockEpoch());
      }
      if (event.key === VAULT_MUTATION_SYNC_STORAGE_KEY) {
        handleVaultMutationSyncStorageValue(event.newValue);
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