/**
 * Guest → signed-in BYOK adoption (option A).
 *
 * Ciphertext is AES-GCM-bound to `userId` AAD. Blind-copying the record into the
 * destination scope leaves an unreadable key that UI still reports as configured.
 * Rewrap: unwrap under the guest identity, wrap under the destination, write only
 * after success; roll back the destination slot on adoption failure.
 */

import {
  createUserScopedStorageDriver,
  scopedStorageKey,
  type StorageDriver,
} from "@/lib/account/user-scoped-storage";
import { wrapByokApiKeyForStorage } from "./crypto";
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
  keyHintFromApiKey,
  readByokApiKey,
  readByokCredentialRecord,
  validateByokApiKeyFormat,
  validateByokConfig,
  type ByokCredentialRecordV1,
  type ByokStorageDriver,
} from "./storage";

export type RewrapByokAdoptionResult =
  | { status: "none" }
  | { status: "skipped_destination_occupied" }
  | { status: "unreadable_skipped" }
  | { status: "rewrapped"; writtenRaw: string };

function driverTag(driver: ByokStorageDriver): object {
  return driver as object;
}

/**
 * Build the destination record in memory (crypto) without writing storage.
 * The final write must re-check that the destination slot is still empty.
 */
async function prepareRewrappedByokRecord(input: {
  guestDriver: ByokStorageDriver;
  clerkDriver: ByokStorageDriver;
  guestUserId: string;
  clerkUserId: string;
  guestVaultKey?: Uint8Array | null;
  destinationVaultKey?: Uint8Array | null;
}): Promise<
  | { status: "none" }
  | { status: "unreadable_skipped" }
  | { status: "prepared"; writtenRaw: string }
> {
  const guestRecord = readByokCredentialRecord(input.guestDriver);
  if (!guestRecord) {
    return { status: "none" };
  }

  const apiKey = await readByokApiKey(input.guestDriver, {
    userId: input.guestUserId,
    vaultKey: input.guestVaultKey,
  });
  if (!apiKey) {
    return { status: "unreadable_skipped" };
  }

  const format = validateByokApiKeyFormat(apiKey);
  if (!format.ok) {
    return { status: "unreadable_skipped" };
  }
  const configCheck = validateByokConfig({
    providerKind: guestRecord.providerKind,
    providerId: guestRecord.providerId,
    modelId: guestRecord.modelId,
    baseUrl: guestRecord.baseUrl,
    apiKey,
  });
  if (!configCheck.ok) {
    return { status: "unreadable_skipped" };
  }

  const wrapped = await wrapByokApiKeyForStorage({
    driverTag: driverTag(input.clerkDriver),
    apiKey: apiKey.trim(),
    providerId: guestRecord.providerId,
    userId: input.clerkUserId,
    vaultKey: input.destinationVaultKey,
  });

  const record: ByokCredentialRecordV1 = {
    version: 1,
    providerKind: guestRecord.providerKind,
    providerId: guestRecord.providerId,
    modelId: guestRecord.modelId.trim(),
    baseUrl: guestRecord.baseUrl?.trim() || undefined,
    keyHint: keyHintFromApiKey(apiKey),
    wrapMode: wrapped.mode,
    ivB64: wrapped.ivB64,
    ctB64: wrapped.ctB64,
    updatedAt: new Date().toISOString(),
  };

  return { status: "prepared", writtenRaw: JSON.stringify(record) };
}

export async function rewrapByokCredentialsForAdoption(input: {
  guestUserId: string;
  clerkUserId: string;
  /** Shared underlying storage (preferred). When omitted, pass both drivers. */
  base?: StorageDriver | null;
  guestDriver?: ByokStorageDriver | null;
  clerkDriver?: ByokStorageDriver | null;
  guestVaultKey?: Uint8Array | null;
  destinationVaultKey?: Uint8Array | null;
}): Promise<RewrapByokAdoptionResult> {
  const guestUserId = input.guestUserId.trim();
  const clerkUserId = input.clerkUserId.trim();
  if (!guestUserId || !clerkUserId) {
    return { status: "none" };
  }

  const guestDriver = (input.base
    ? createUserScopedStorageDriver(input.base, guestUserId)
    : input.guestDriver) as ByokStorageDriver | null | undefined;
  const clerkDriver = (input.base
    ? createUserScopedStorageDriver(input.base, clerkUserId)
    : input.clerkDriver) as ByokStorageDriver | null | undefined;
  if (!guestDriver || !clerkDriver) {
    return { status: "none" };
  }

  // Fast path: destination already has BYOK — never clobber.
  if (readByokCredentialRecord(clerkDriver) != null) {
    return { status: "skipped_destination_occupied" };
  }
  if (readByokCredentialRecord(guestDriver) == null) {
    return { status: "none" };
  }

  // Crypto first (slow). Do not write until we re-check the destination slot.
  const prepared = await prepareRewrappedByokRecord({
    guestDriver,
    clerkDriver,
    guestUserId,
    clerkUserId,
    guestVaultKey: input.guestVaultKey,
    destinationVaultKey: input.destinationVaultKey,
  });
  if (prepared.status !== "prepared") {
    return prepared;
  }

  // Guard against a concurrent tab that filled the destination during wrap.
  if (readByokCredentialRecord(clerkDriver) != null) {
    return { status: "skipped_destination_occupied" };
  }

  clerkDriver.setItem(BYOK_CREDENTIALS_STORAGE_KEY, prepared.writtenRaw);

  const writtenRaw = clerkDriver.getItem(BYOK_CREDENTIALS_STORAGE_KEY);
  if (writtenRaw !== prepared.writtenRaw) {
    // Another writer won the slot after our setItem — do not claim ownership
    // (rollback must not delete their credentials).
    return { status: "skipped_destination_occupied" };
  }
  return { status: "rewrapped", writtenRaw: prepared.writtenRaw };
}

/**
 * CAS-ish rollback: remove destination BYOK only if it still matches the bytes
 * we wrote during rewrap. Never touches the guest slot.
 */
export function rollbackRewrappedByokCredentialsIfUnchanged(input: {
  clerkUserId: string;
  base: StorageDriver;
  writtenRaw: string;
}): boolean {
  const clerkUserId = input.clerkUserId.trim();
  if (!clerkUserId || !input.writtenRaw) {
    return false;
  }
  const key = scopedStorageKey(BYOK_CREDENTIALS_STORAGE_KEY, clerkUserId);
  const current = input.base.getItem(key);
  if (current == null) {
    return false;
  }
  if (current !== input.writtenRaw) {
    return false;
  }
  input.base.removeItem(key);
  return true;
}
