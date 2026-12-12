import { ACCEPTANCE_USER_HEADER, isAcceptanceE2EClientEnabled } from "./acceptance-mode";
import { ACCOUNTLESS_USER_HEADER } from "@/lib/identity/accountless-shared";
import { isLocalGuestUserId } from "@/lib/account/local-guest-identity";
import { isClerkPublishableKeyConfigured } from "@/lib/clerk/is-clerk-configured";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

/** Headers to attach on acceptance E2E API calls so the server can resolve guest identity. */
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
