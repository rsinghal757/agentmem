/**
 * Browser helpers for loading BYOK credentials and attaching pass-through
 * headers to hosted chat / status probes.
 */

import {
  getAccountScopedStorageDriver,
  getActiveAccountStorageDriver,
  getActiveAccountUserId,
} from "@/lib/account/account-scope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import type {
  ByokCredentialStatus,
  ByokCredentials,
  InferenceCredentialMode,
} from "@/types/inference-credentials";
import {
  buildByokPassThroughHeaders,
  buildExplicitProviderConsentHeaders,
  buildHostedSelectionHintHeaders,
} from "./headers";
import { readClientInferencePreferences } from "@/lib/inference/preferences/client-storage";
import {
  clearByokCredentials,
  getByokCredentialStatus,
  hasByokCredentialsConfigured,
  readByokCredentials,
  saveByokCredentials,
} from "./storage";
import {
  clearByokCredentialSession,
  peekByokCredentialSession,
  primeByokCredentialSession,
} from "./session";
import {
  readInferenceCredentialMode,
  writeInferenceCredentialMode,
} from "./mode";
import { getClientProviderConsents } from "./client-consents";
import { resolveByokProviderId } from "./create-model";

function resolveDriver(userId?: string | null) {
  if (userId) {
    return getAccountScopedStorageDriver(userId);
  }
  return getActiveAccountStorageDriver();
}

function vaultKeyIfUnlocked(): Uint8Array | null {
  try {
    return getVaultKeySession().getUnlocked()?.vaultKey ?? null;
  } catch {
    return null;
  }
}

export function getClientInferenceMode(
  userId?: string | null,
): InferenceCredentialMode {
  return readInferenceCredentialMode(resolveDriver(userId));
}

export function setClientInferenceMode(
  mode: InferenceCredentialMode,
  userId?: string | null,
): void {
  const driver = resolveDriver(userId);
  if (!driver) {
    throw new Error("account_scope_required_for_inference_mode");
  }
  writeInferenceCredentialMode(driver, mode);
}

export function getClientByokStatus(
  userId?: string | null,
): ByokCredentialStatus | null {
  const driver = resolveDriver(userId);
  if (!driver) return null;
  return getByokCredentialStatus(driver);
}

export function clientHasByokConfigured(userId?: string | null): boolean {
  const driver = resolveDriver(userId);
  if (!driver) return false;
  return hasByokCredentialsConfigured(driver);
}

export async function loadClientByokCredentials(
  userId?: string | null,
): Promise<ByokCredentials | null> {
  const uid = userId ?? getActiveAccountUserId();
  if (!uid) return null;

  const cached = peekByokCredentialSession(uid);
  if (cached) return cached;

  const driver = resolveDriver(uid);
  if (!driver) return null;
  const credentials = await readByokCredentials(driver, {
    vaultKey: vaultKeyIfUnlocked(),
    userId: uid,
  });
  if (credentials) {
    primeByokCredentialSession({ userId: uid, ...credentials });
  }
  return credentials;
}

export async function saveClientByokCredentials(
  credentials: ByokCredentials,
  userId?: string | null,
): Promise<ByokCredentialStatus> {
  const uid = userId ?? getActiveAccountUserId();
  if (!uid) {
    throw new Error("account_scope_required_for_byok");
  }
  const driver = resolveDriver(uid);
  if (!driver) {
    throw new Error("account_scope_required_for_byok");
  }
  const status = await saveByokCredentials(driver, credentials, {
    vaultKey: vaultKeyIfUnlocked(),
    userId: uid,
  });
  primeByokCredentialSession({ userId: uid, ...credentials });
  writeInferenceCredentialMode(driver, "byok");
  return status;
}

export function clearClientByokCredentials(userId?: string | null): void {
  const uid = userId ?? getActiveAccountUserId();
  const driver = resolveDriver(uid);
  if (driver) {
    clearByokCredentials(driver);
  }
  clearByokCredentialSession();
}

/**
 * Headers for `/api/chat` (and status probes): inference mode, BYOK pass-through
 * when active, hosted selection hint from on-device prefs, and explicit consents.
 */
export async function buildClientByokChatHeaders(
  userId?: string | null,
): Promise<Record<string, string>> {
  const mode = getClientInferenceMode(userId);
  if (mode === "byok") {
    const credentials = await loadClientByokCredentials(userId);
    if (!credentials) {
      return {
        "x-agentmem-inference-mode": "byok",
      };
    }
    const headers = buildByokPassThroughHeaders(credentials);
    const providerId = resolveByokProviderId(credentials);
    const consentedAt = getClientProviderConsents(userId)[providerId];
    if (consentedAt) {
      Object.assign(
        headers,
        buildExplicitProviderConsentHeaders(providerId, consentedAt),
      );
    }
    return headers;
  }

  const headers: Record<string, string> = {
    "x-agentmem-inference-mode": "hosted",
  };
  const prefs = readClientInferencePreferences(userId);
  const providerId = prefs?.providerId;
  if (prefs?.providerId && prefs.modelId) {
    Object.assign(
      headers,
      buildHostedSelectionHintHeaders({
        providerId: prefs.providerId,
        modelId: prefs.modelId,
      }),
    );
  }
  if (providerId) {
    const consentedAt = getClientProviderConsents(userId)[providerId];
    if (consentedAt) {
      Object.assign(
        headers,
        buildExplicitProviderConsentHeaders(providerId, consentedAt),
      );
    }
  }
  return headers;
}
