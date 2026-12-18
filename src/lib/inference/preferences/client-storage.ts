/**
 * Account-scoped client storage for inference provider/model preferences.
 * Used for accountless local-guest mode where hosted `/api/settings/inference`
 * requires authenticated identity.
 */

import {
  getAccountScopedStorageDriver,
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import type { StorageDriver } from "@/lib/account/user-scoped-storage";

export const CLIENT_INFERENCE_PREFERENCES_KEY =
  "0xmem.inference.preferences.v1";

export type ClientInferencePreferences = {
  providerId: string;
  modelId: string;
};

function resolveDriver(userId?: string | null): StorageDriver | null {
  if (userId) {
    return getAccountScopedStorageDriver(userId);
  }
  return getActiveAccountStorageDriver();
}

function parsePreferences(raw: string | null): ClientInferencePreferences | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.providerId !== "string" ||
      record.providerId.length === 0 ||
      typeof record.modelId !== "string"
    ) {
      return null;
    }
    return {
      providerId: record.providerId,
      modelId: record.modelId,
    };
  } catch {
    return null;
  }
}

export function readClientInferencePreferences(
  userId?: string | null,
): ClientInferencePreferences | null {
  return parsePreferences(
    resolveDriver(userId)?.getItem(CLIENT_INFERENCE_PREFERENCES_KEY) ?? null,
  );
}

export function writeClientInferencePreferences(
  userId: string | null | undefined,
  prefs: ClientInferencePreferences,
): void {
  const uid = userId ?? getActiveAccountUserId();
  if (!uid) {
    throw new Error("account_scope_required_for_inference_preferences");
  }
  const driver = resolveDriver(uid);
  if (!driver) {
    throw new Error("account_scope_required_for_inference_preferences");
  }
  driver.setItem(
    CLIENT_INFERENCE_PREFERENCES_KEY,
    JSON.stringify({
      providerId: prefs.providerId,
      modelId: prefs.modelId,
    }),
  );
}
