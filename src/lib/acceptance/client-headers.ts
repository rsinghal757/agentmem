import { ACCEPTANCE_USER_HEADER, isAcceptanceE2EClientEnabled } from "./acceptance-mode";
import { ACCOUNTLESS_USER_HEADER } from "@/lib/identity/accountless-shared";
import { isLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

/**
 * Headers for non-hosted APIs (settings / BYOK / chat) in accountless or acceptance mode.
 * May attach `x-agentmem-local-user-id` for local-guest settings — that header never
 * authorizes hosted vault storage (see {@link buildHostedStorageAuthHeaders}).
 */
export function buildAcceptanceE2EHeaders(userId?: string | null): Record<string, string> {
  if (isAcceptanceE2EClientEnabled()) {
    const id = userId ?? readOfflineVaultUserId();
    if (!id) return {};
    return { [ACCEPTANCE_USER_HEADER]: id };
  }

  // Ordinary accountless production (no Clerk publishable key): send local-guest id.
  if (isClerkPublishableKeyConfigured()) {
    return {};
  }
  const id = userId ?? readOfflineVaultUserId();
  if (!id || !isLocalGuestUserId(id)) {
    return {};
  }
  return { [ACCOUNTLESS_USER_HEADER]: id };
}

/**
 * Headers for hosted vault / storage APIs only.
 * Never attaches `x-agentmem-local-user-id` — guest ids do not authorize hosted storage.
 * In gated acceptance E2E, attaches `x-acceptance-user-id` when a user id is available.
 * With Clerk configured, returns {} and relies on session cookies.
 */
export function buildHostedStorageAuthHeaders(
  userId?: string | null,
): Record<string, string> {
  if (!isAcceptanceE2EClientEnabled()) {
    return {};
  }
  const id = userId ?? readOfflineVaultUserId();
  if (!id) return {};
  return { [ACCEPTANCE_USER_HEADER]: id };
}

/** True when the client can attempt hosted vault auth (Clerk cookies or acceptance E2E). */
export function canAttemptHostedStorageAuth(): boolean {
  return isClerkPublishableKeyConfigured() || isAcceptanceE2EClientEnabled();
}
