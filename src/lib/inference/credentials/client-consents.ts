/**
 * Account-scoped client storage for explicit inference provider consents.
 * Used when hosted settings APIs are unavailable (accountless local mode) and
 * as the source of consent headers passed with BYOK chat requests.
 */

import {
  getAccountScopedStorageDriver,
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import type { StorageDriver } from "@/lib/account/user-scoped-storage";

export const CLIENT_PROVIDER_CONSENTS_KEY = "0xmem.inference.provider-consents.v1";

function resolveDriver(userId?: string | null): StorageDriver | null {
  if (userId) {
    return getAccountScopedStorageDriver(userId);
  }
  return getActiveAccountStorageDriver();
}

function parseConsents(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.length > 0) {
        out[key] = value;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function readClientProviderConsents(
  driver: StorageDriver | null | undefined,
): Record<string, string> {
  if (!driver) return {};
  return parseConsents(driver.getItem(CLIENT_PROVIDER_CONSENTS_KEY));
}

export function getClientProviderConsents(
  userId?: string | null,
): Record<string, string> {
  return readClientProviderConsents(resolveDriver(userId));
}

/** Persist explicit consent for a provider; returns the recorded ISO timestamp. */
export function recordClientProviderConsent(
  providerId: string,
  userId?: string | null,
  consentedAt: string = new Date().toISOString(),
): string {
  const uid = userId ?? getActiveAccountUserId();
  if (!uid) {
    throw new Error("account_scope_required_for_inference_consent");
  }
  const driver = resolveDriver(uid);
  if (!driver) {
    throw new Error("account_scope_required_for_inference_consent");
  }
  const next = {
    ...readClientProviderConsents(driver),
    [providerId]: consentedAt,
  };
  driver.setItem(CLIENT_PROVIDER_CONSENTS_KEY, JSON.stringify(next));
  return consentedAt;
}

export function clearClientProviderConsent(
  providerId: string,
  userId?: string | null,
): void {
  const driver = resolveDriver(userId);
  if (!driver) return;
  const current = readClientProviderConsents(driver);
  if (!(providerId in current)) return;
  delete current[providerId];
  driver.setItem(CLIENT_PROVIDER_CONSENTS_KEY, JSON.stringify(current));
}
