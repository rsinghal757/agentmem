"use client";

import { useAuth } from "@clerk/nextjs";
import { useEffect } from "react";
import { syncAccountScopeFromAuth } from "@/lib/account/account-scope-host-sync";
import { ensureAccountRuntimeTeardownRegistered } from "@/lib/account/account-runtime-teardown";
import { subscribeEncryptedGuestAdoption } from "@/lib/account/guest-adoption-consent";
import {
  getClientVaultStorage,
  getInnerClientVaultStorage,
} from "@/lib/vault/client/local-storage";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";

/**
 * Binds Nostr / vault-key / relay preference storage to the active Clerk user
 * (or the remembered offline / local-guest user). Tears down in-memory secrets
 * on explicit sign-out and on account switch. When signing in after a guest
 * session, adopts guest notes + scoped keys into the Clerk user namespace —
 * encrypted guest vaults require explicit consent and reseal verification.
 */
export function AccountScopeHost() {
  const { isLoaded, isSignedIn, userId } = useAuth();
  const signedIn = isSignedIn === true;

  useEffect(() => {
    ensureAccountRuntimeTeardownRegistered();
    if (!isLoaded) return;

    let cancelled = false;
    let running: Promise<void> | null = null;

    const run = async () => {
      if (cancelled) return;
      await syncAccountScopeFromAuth({
        isLoaded,
        isSignedIn: signedIn,
        userId,
        getInnerStorage: () => getInnerClientVaultStorage(),
        getClientStorage: () => getClientVaultStorage(),
        ensureRelaySyncLifecycle: () => ensureClientRelaySyncLifecycle(),
        isCancelled: () => cancelled,
      });
    };

    const enqueue = () => {
      running = (running ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          if (cancelled) return;
          await run();
        });
      void running;
    };

    enqueue();
    const unsubscribe = subscribeEncryptedGuestAdoption(() => {
      enqueue();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isLoaded, signedIn, userId]);

  return null;
}
