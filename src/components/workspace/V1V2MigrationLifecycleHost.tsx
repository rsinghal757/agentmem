"use client";

import { useEffect, useState } from "react";
import {
  getActiveAccountUserId,
  subscribeActiveAccountUserId,
} from "@/lib/account/account-scope";
import { useVaultSessionUnlocked } from "@/lib/vault/client/use-vault-session-unlocked";
import { useVaultLockEpoch } from "@/lib/vault/client/use-vault-lock-epoch";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import {
  ensureV1V2MigrationLifecycle,
  stopV1V2MigrationLifecycle,
} from "@/lib/vault/client/v1-v2-migration-lifecycle";

/**
 * Resumes leftover hosted/local V1→V2 envelope migration after ordinary unlock.
 * No UI — progress is published via the migration runtime snapshot.
 */
export function V1V2MigrationLifecycleHost() {
  const [accountUserId, setAccountUserId] = useState<string | null>(() =>
    getActiveAccountUserId(),
  );
  const unlocked = useVaultSessionUnlocked();
  // Subscribe to lock-epoch remounts so encryptionEnabled is re-read after
  // unlock/enable (a stale render-time capture was not reactive).
  const lockEpoch = useVaultLockEpoch();
  const encryptionEnabled = getVaultKeySession().isEncryptionEnabled();

  useEffect(() => subscribeActiveAccountUserId(setAccountUserId), []);

  useEffect(() => {
    if (!accountUserId || !unlocked || !encryptionEnabled) {
      stopV1V2MigrationLifecycle();
      return;
    }
    return ensureV1V2MigrationLifecycle(accountUserId);
  }, [accountUserId, unlocked, encryptionEnabled, lockEpoch]);

  return null;
}
