import type {
  ByokCredentialConfig,
  ByokCredentialStatus,
  ByokCredentials,
  ByokProviderKind,
} from "@/types/inference-credentials";
import {
  unwrapByokApiKeyFromStorage,
  wrapByokApiKeyForStorage,
} from "./crypto";
import { validatePublicHttpsUrl } from "./validate-base-url";

export const BYOK_CREDENTIALS_STORAGE_KEY = "0xmem.inference.byok.v1";

export type ByokStorageDriver = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type ByokCredentialRecordV1 = {
  version: 1;
  providerKind: ByokProviderKind;
  providerId: string;
  modelId: string;
  baseUrl?: string;
  keyHint: string;
  wrapMode: "vault" | "device";
  ivB64: string;
  ctB64: string;
  updatedAt: string;
};

export type ReadByokOptions = {
  vaultKey?: Uint8Array | null;
  /** Account scope bound into AES-GCM AAD. Required for wrap/unwrap. */
  userId?: string | null;
};

function driverTag(driver: ByokStorageDriver): object {
  return driver as object;
}

function parseRecord(raw: string): ByokCredentialRecordV1 | null {
  try {
    const parsed = JSON.parse(raw) as ByokCredentialRecordV1;
    if (parsed?.version !== 1) return null;
    if (typeof parsed.providerKind !== "string") return null;
    if (typeof parsed.providerId !== "string") return null;
    if (typeof parsed.ivB64 !== "string" || typeof parsed.ctB64 !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function keyHintFromApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  if (trimmed.length <= 4) return trimmed;
  return trimmed.slice(-4);
}

export function validateByokApiKeyFormat(
  apiKey: string,
): { ok: true } | { ok: false; error: "empty" } {
  if (!apiKey || apiKey.trim().length === 0) {
    return { ok: false, error: "empty" };
  }
  return { ok: true };
}

export function validateByokConfig(
  config: ByokCredentialConfig,
): { ok: true } | { ok: false; error: string } {
  if (!config.providerKind) {
    return { ok: false, error: "provider_required" };
  }
  if (!config.modelId?.trim()) {
    return { ok: false, error: "model_required" };
  }
  if (
    config.providerKind === "openai-compatible" &&
    !config.baseUrl?.trim()
  ) {
    return { ok: false, error: "base_url_required" };
  }
  if (config.baseUrl?.trim()) {
    const url = validatePublicHttpsUrl(config.baseUrl.trim());
    if (!url.ok) {
      return { ok: false, error: "base_url_invalid" };
    }
  }
  return { ok: true };
}

export function readByokCredentialRecord(
  driver: ByokStorageDriver,
): ByokCredentialRecordV1 | null {
  const raw = driver.getItem(BYOK_CREDENTIALS_STORAGE_KEY);
  if (!raw) return null;
  return parseRecord(raw);
}

export function hasByokCredentialsConfigured(driver: ByokStorageDriver): boolean {
  return readByokCredentialRecord(driver) != null;
}

export function getByokCredentialStatus(
  driver: ByokStorageDriver,
): ByokCredentialStatus | null {
  const record = readByokCredentialRecord(driver);
  if (!record) return null;
  return {
    configured: true,
    providerKind: record.providerKind,
    providerId: record.providerId,
    modelId: record.modelId,
    baseUrl: record.baseUrl,
    keyHint: record.keyHint,
    wrapMode: record.wrapMode,
    updatedAt: record.updatedAt,
  };
}

export async function readByokApiKey(
  driver: ByokStorageDriver,
  options?: ReadByokOptions,
): Promise<string | null> {
  const record = readByokCredentialRecord(driver);
  if (!record) return null;
  const userId = options?.userId?.trim();
  if (!userId) return null;
  try {
    return await unwrapByokApiKeyFromStorage({
      driverTag: driverTag(driver),
      providerId: record.providerId,
      userId,
      ivB64: record.ivB64,
      ctB64: record.ctB64,
      mode: record.wrapMode,
      vaultKey: options?.vaultKey,
    });
  } catch {
    return null;
  }
}

export async function readByokCredentials(
  driver: ByokStorageDriver,
  options?: ReadByokOptions,
): Promise<ByokCredentials | null> {
  const record = readByokCredentialRecord(driver);
  if (!record) return null;
  const apiKey = await readByokApiKey(driver, options);
  if (!apiKey) return null;
  return {
    providerKind: record.providerKind,
    providerId: record.providerId,
    modelId: record.modelId,
    baseUrl: record.baseUrl,
    apiKey,
  };
}

export async function saveByokCredentials(
  driver: ByokStorageDriver,
  input: ByokCredentials,
  options?: ReadByokOptions,
): Promise<ByokCredentialStatus> {
  const format = validateByokApiKeyFormat(input.apiKey);
  if (!format.ok) {
    throw new Error("byok_api_key_empty");
  }
  const configCheck = validateByokConfig(input);
  if (!configCheck.ok) {
    throw new Error(`byok_config_${configCheck.error}`);
  }

  const userId = options?.userId?.trim();
  if (!userId) {
    throw new Error("byok_wrap_requires_user_id");
  }

  const wrapped = await wrapByokApiKeyForStorage({
    driverTag: driverTag(driver),
    apiKey: input.apiKey.trim(),
    providerId: input.providerId,
    userId,
    vaultKey: options?.vaultKey,
  });

  const record: ByokCredentialRecordV1 = {
    version: 1,
    providerKind: input.providerKind,
    providerId: input.providerId,
    modelId: input.modelId.trim(),
    baseUrl: input.baseUrl?.trim() || undefined,
    keyHint: keyHintFromApiKey(input.apiKey),
    wrapMode: wrapped.mode,
    ivB64: wrapped.ivB64,
    ctB64: wrapped.ctB64,
    updatedAt: new Date().toISOString(),
  };

  driver.setItem(BYOK_CREDENTIALS_STORAGE_KEY, JSON.stringify(record));

  return {
    configured: true,
    providerKind: record.providerKind,
    providerId: record.providerId,
    modelId: record.modelId,
    baseUrl: record.baseUrl,
    keyHint: record.keyHint,
    wrapMode: record.wrapMode,
    updatedAt: record.updatedAt,
  };
}

export function clearByokCredentials(driver: ByokStorageDriver): void {
  driver.removeItem(BYOK_CREDENTIALS_STORAGE_KEY);
}
