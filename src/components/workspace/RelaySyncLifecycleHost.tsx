"use client";

import { useEffect, useState } from "react";
import {
  getActiveAccountUserId,
  subscribeActiveAccountUserId,
} from "@/lib/account/account-scope";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/** Keeps relay pull/flush/backfill alive for the active account's workspace session. */
export function RelaySyncLifecycleHost() {
  const [accountUserId, setAccountUserId] = useState<string | null>(() =>
    getActiveAccountUserId(),
  );

  useEffect(() => subscribeActiveAccountUserId(setAccountUserId), []);

  useEffect(() => {
    if (!accountUserId) return;
    return ensureClientRelaySyncLifecycle();
  }, [accountUserId]);

  return null;
}
