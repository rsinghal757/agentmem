/**
 * Accountless local-first (Wave 3 / P2-1) guest identity.
 *
 * Guest vaults are browser-local profiles with ids under {@link LOCAL_GUEST_USER_ID_PREFIX}.
 * They share the Wave 1 `::user:<id>` isolation model with Clerk users, never touch
 * hosted APIs by themselves, and can be adopted into a Clerk user on later sign-in.
 */

import {
  bindAccountScope,
  getAccountScopedStorageDriver,
} from "@/lib/account/account-scope";
import {
  ACCOUNT_ISOLATED_STORAGE_KEYS,
  scopedStorageKey,
  type StorageDriver,
} from "@/lib/account/user-scoped-storage";
import {
  ACCEPTANCE_USER_ID_PREFIX,
  isAcceptanceE2EClientEnabled,
  isAcceptanceUserId,
} from "@/lib/acceptance/acceptance-mode";
import {
  BYOK_CREDENTIALS_STORAGE_KEY,
} from "@/lib/inference/credentials/storage";
import {
  rewrapByokCredentialsForAdoption,
} from "@/lib/inference/credentials/adoption-rewrap";
import {
  isLocalVaultFeatureEnabled,
  writeVaultPersistenceMode,
} from "@/lib/vault/client/mode";
import {
  readOfflineVaultUserId,
  rememberVaultUserId,
} from "@/lib/vault/client/offline-vault-user";
import type { VaultStorage } from "@/types/vault";

type CreateOnlyVaultStorage = VaultStorage & {
  writeCreateOnly?: (
    userId: string,
    path: string,
    content: string,
  ) => Promise<"created" | "already_exists">;
};

export const LOCAL_GUEST_USER_ID_PREFIX = "local-guest:";

/** Dispatched on `window` after guest workspace start so layout can remount. */
export const LOCAL_GUEST_WORKSPACE_CHANGED_EVENT = "agentmem:local-guest-changed";

export function isLocalGuestUserId(userId: string | null | undefined): boolean {
  return (
    typeof userId === "string" &&
    (userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX) || isAcceptanceUserId(userId))
  );
}

/**
 * True only for forgeable accountless `local-guest:…` ids (not `acceptance:`).
 * Hosted settings / nostr APIs must not be called for these clients; use
 * on-device storage instead.
 */
export function isAccountlessLocalGuestUserId(
  userId: string | null | undefined,
): boolean {
  return (
    typeof userId === "string" && userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)
  );
}

export function createLocalGuestUserId(): string {
  const id =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `guest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  // Acceptance E2E uses the dedicated non-Clerk `acceptance:` prefix.
  if (isAcceptanceE2EClientEnabled()) {
    return `${ACCEPTANCE_USER_ID_PREFIX}${id}`;
  }
  return `${LOCAL_GUEST_USER_ID_PREFIX}${id}`;
}

/**
 * Return the remembered vault user id, creating a stable guest id when none exists.
 * Never replaces an existing remembered id (Clerk offline resume or prior guest).
 */
export function ensureLocalGuestVaultUserId(): string {
  const existing = readOfflineVaultUserId();
  if (existing) {
    return existing;
  }
  const guestId = createLocalGuestUserId();
  rememberVaultUserId(guestId);
  return guestId;
}

/**
 * Signed-out users may open the local workspace when local vault is enabled and
 * a vault user id is remembered (guest from "Start locally", or prior Clerk id
 * preserved across passive session loss).
 */
export function canEnterAccountlessLocalWorkspace(input: {
  localVaultEnabled: boolean;
  rememberedUserId: string | null;
}): boolean {
  if (!input.localVaultEnabled) {
    return false;
  }
  return Boolean(input.rememberedUserId);
}

export type StartAccountlessLocalWorkspaceResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "local_vault_disabled" };

function emitLocalGuestWorkspaceChanged(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.dispatchEvent(new Event(LOCAL_GUEST_WORKSPACE_CHANGED_EVENT));
  } catch {
    // Ignore environments without Event / window.
  }
}

/**
 * Initialize or resume a local-only vault session without a live Clerk session:
 * ensure a vault user id (create guest when brand-new), force local persistence
 * mode, bind account scope. No hosted network I/O.
 */
export async function startAccountlessLocalWorkspace(): Promise<StartAccountlessLocalWorkspaceResult> {
  if (!isLocalVaultFeatureEnabled()) {
    return { ok: false, reason: "local_vault_disabled" };
  }

  const userId = ensureLocalGuestVaultUserId();
  writeVaultPersistenceMode("local");
  rememberVaultUserId(userId);
  await bindAccountScope({
    userId,
    rememberedUserId: userId,
  });
  emitLocalGuestWorkspaceChanged();
  return { ok: true, userId };
}

/** True when signed-out UI should open the workspace instead of Landing. */
export function isAccountlessLocalWorkspaceActive(): boolean {
  return canEnterAccountlessLocalWorkspace({
    localVaultEnabled: isLocalVaultFeatureEnabled(),
    rememberedUserId: readOfflineVaultUserId(),
  });
}

export type AdoptLocalGuestVaultResult = {
  notesImported: number;
  notesSkipped: number;
  notesConflicted: number;
  keysMigrated: string[];
};

/**
 * Copy guest vault markdown + account-isolated localStorage into a Clerk user
 * namespace. Does not delete guest rows (caller may purge later). Imports use
 * atomic create-only writes — concurrent destination creation is a conflict,
 * never an overwrite.
 */
export async function adoptLocalGuestVaultOnSignIn(input: {
  guestUserId: string;
  clerkUserId: string;
  storage: VaultStorage;
  baseStorage?: StorageDriver | null;
}): Promise<AdoptLocalGuestVaultResult> {
  const { guestUserId, clerkUserId, storage } = input;
  if (!isLocalGuestUserId(guestUserId)) {
    throw new Error("adopt_requires_local_guest_user");
  }
  if (!clerkUserId || isLocalGuestUserId(clerkUserId)) {
    throw new Error("adopt_requires_clerk_user");
  }
  const createOnlyStorage = storage as CreateOnlyVaultStorage;
  const writeCreateOnly = createOnlyStorage.writeCreateOnly?.bind(
    createOnlyStorage,
  );
  if (typeof writeCreateOnly !== "function") {
    throw new Error("adopt_requires_create_only_storage");
  }

  const paths = await storage.list(guestUserId, "", true);
  let notesImported = 0;
  let notesSkipped = 0;
  let notesConflicted = 0;

  for (const path of paths) {
    const content = await storage.read(guestUserId, path);
    if (content === null) {
      continue;
    }
    const outcome = await writeCreateOnly(clerkUserId, path, content);
    if (outcome === "created") {
      notesImported += 1;
      continue;
    }
    // Concurrent (or pre-existing) destination note — never overwrite.
    const existing = await storage.read(clerkUserId, path);
    if (existing === content) {
      notesSkipped += 1;
      continue;
    }
    notesConflicted += 1;
  }

  const keysMigrated: string[] = [];
  const base =
    input.baseStorage ??
    (typeof globalThis.localStorage !== "undefined"
      ? (globalThis.localStorage as unknown as StorageDriver)
      : null);

  if (base) {
    for (const logicalKey of ACCOUNT_ISOLATED_STORAGE_KEYS) {
      // BYOK ciphertext is AAD-bound to userId — never byte-copy it.
      if (logicalKey === BYOK_CREDENTIALS_STORAGE_KEY) {
        continue;
      }
      const guestKey = scopedStorageKey(logicalKey, guestUserId);
      const clerkKey = scopedStorageKey(logicalKey, clerkUserId);
      const guestValue = base.getItem(guestKey);
      if (guestValue == null) {
        continue;
      }
      if (base.getItem(clerkKey) == null) {
        base.setItem(clerkKey, guestValue);
        keysMigrated.push(logicalKey);
      }
    }
    const byok = await rewrapByokCredentialsForAdoption({
      guestUserId,
      clerkUserId,
      base,
    });
    if (byok.status === "rewrapped") {
      keysMigrated.push(BYOK_CREDENTIALS_STORAGE_KEY);
    }
  } else {
    const guestDriver = getAccountScopedStorageDriver(guestUserId);
    const clerkDriver = getAccountScopedStorageDriver(clerkUserId);
    if (guestDriver && clerkDriver) {
      for (const logicalKey of ACCOUNT_ISOLATED_STORAGE_KEYS) {
        if (logicalKey === BYOK_CREDENTIALS_STORAGE_KEY) {
          continue;
        }
        const guestValue = guestDriver.getItem(logicalKey);
        if (guestValue == null) {
          continue;
        }
        if (clerkDriver.getItem(logicalKey) == null) {
          clerkDriver.setItem(logicalKey, guestValue);
          keysMigrated.push(logicalKey);
        }
      }
      const byok = await rewrapByokCredentialsForAdoption({
        guestUserId,
        clerkUserId,
        guestDriver,
        clerkDriver,
      });
      if (byok.status === "rewrapped") {
        keysMigrated.push(BYOK_CREDENTIALS_STORAGE_KEY);
      }
    }
  }

  return { notesImported, notesSkipped, notesConflicted, keysMigrated };
}
