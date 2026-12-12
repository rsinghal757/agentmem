import { ACCEPTANCE_USER_HEADER, isAcceptanceE2EClientEnabled } from "./acceptance-mode";
import { readOfflineVaultUserId } from "@/lib/vault/client/offline-vault-user";

/** Headers to attach on acceptance E2E API calls so the server can resolve guest identity. */
export function buildAcceptanceE2EHeaders(userId?: string | null): Record<string, string> {
  if (!isAcceptanceE2EClientEnabled()) {
    return {};
  }
  const id = userId ?? readOfflineVaultUserId();
  if (!id) return {};
  return { [ACCEPTANCE_USER_HEADER]: id };
}
