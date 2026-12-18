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
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
  readByokApiKey,
  readByokCredentialRecord,
  saveByokCredentials,
  type ByokStorageDriver,
} from "./storage";

export type RewrapByokAdoptionResult =
  | { status: "none" }
  | { status: "skipped_destination_occupied" }
  | { status: "unreadable_skipped" }
  | { status: "rewrapped"; writtenRaw: string };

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

  const guestRecord = readByokCredentialRecord(guestDriver);
  if (!guestRecord) {
    return { status: "none" };
  }
  if (readByokCredentialRecord(clerkDriver) != null) {
    return { status: "skipped_destination_occupied" };
  }

  const apiKey = await readByokApiKey(guestDriver, {
    userId: guestUserId,
    vaultKey: input.guestVaultKey,
  });
  if (!apiKey) {
    // Do not copy an unreadable credential — destination must not look configured.
    return { status: "unreadable_skipped" };
  }

  await saveByokCredentials(
    clerkDriver,
    {
      providerKind: guestRecord.providerKind,
      providerId: guestRecord.providerId,
      modelId: guestRecord.modelId,
      baseUrl: guestRecord.baseUrl,
      apiKey,
    },
    {
      userId: clerkUserId,
      vaultKey: input.destinationVaultKey,
    },
  );

  const writtenRaw = clerkDriver.getItem(BYOK_CREDENTIALS_STORAGE_KEY);
  if (!writtenRaw) {
    return { status: "unreadable_skipped" };
  }
  return { status: "rewrapped", writtenRaw };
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
