"use client";

import { useEffect } from "react";
import {
  bindAccountScope,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import {
  isAccountlessLocalWorkspaceActive,
  LOCAL_GUEST_WORKSPACE_CHANGED_EVENT,
} from "@/lib/account/local-guest-identity";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";
import { ensureClientRelaySyncLifecycle } from "@/lib/vault/client/relay-sync-lifecycle";
import { ensurePersistedNostrSignerLoaded } from "@/lib/nostr/signer";

/**
 * Keyless (no Clerk) counterpart to {@link AccountScopeHost}.
 * Full document navigations reset in-memory account scope; rebind from the
 * remembered local-guest / offline vault user so Nostr signer ownership and
 * scoped relay settings keep working across Playwright / real reloads.
 */
export function KeylessAccountScopeHost() {
  useEffect(() => {
    let cancelled = false;

    const rebind = async () => {
      if (!isAccountlessLocalWorkspaceActive()) return;
      const userId = readOfflineVaultUserId();
      if (!userId) return;
      if (getActiveAccountUserId() === userId) {
        ensureClientRelaySyncLifecycle();
        await ensurePersistedNostrSignerLoaded(userId);
        return;
      }
      await bindAccountScope({
        userId,
        rememberedUserId: userId,
      });
      if (cancelled) return;
      ensureClientRelaySyncLifecycle();
      await ensurePersistedNostrSignerLoaded(userId);
    };

    const onGuestChanged = () => {
      void rebind();
    };
    const onStorage = () => {
      void rebind();
    };

    void rebind();
    window.addEventListener(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT, onGuestChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener(
        LOCAL_GUEST_WORKSPACE_CHANGED_EVENT,
        onGuestChanged,
      );
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return null;
}
