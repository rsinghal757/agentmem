import {
  countV1EnvelopesAtRest,
  upgradeV1EnvelopesToV2,
  type UpgradeV1ToV2Progress,
  type V1EnvelopeAtRestCounts,
} from "@/lib/crypto/note-migration";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import {
  readNoteCipherSchemaVersion,
  writeNoteCipherSchemaVersion,
} from "@/lib/crypto/vault-key-storage";
import { getAccountScopedStorageDriver } from "@/lib/account/account-scope";
import { getClientVaultStorage } from "./local-storage";
import { HostedCasVaultStorage } from "./hosted-cas-vault-storage";
import type { VaultStorage } from "@/types/vault";

export type { UpgradeV1ToV2Progress, V1EnvelopeAtRestCounts } from "@/lib/crypto/note-migration";

export type AtRestV1EnvelopeCounts = {
  local: V1EnvelopeAtRestCounts;
  hosted: V1EnvelopeAtRestCounts;
  total: number;
};

export type UpgradeV1ToV2AtRestProgress = UpgradeV1ToV2Progress & {
  local?: UpgradeV1ToV2Progress;
  hosted?: UpgradeV1ToV2Progress;
};

export type RunUpgradeV1EnvelopesToV2Options = {
  hostedEncryptionEnabled?: boolean;
  /**
   * When false, data-plane upgrades still run but the schema marker is not flipped
   * and `complete` stays false (e.g. hosted policy could not be confirmed offline).
   */
  flipSchemaOnComplete?: boolean;
  onProgress?: (progress: UpgradeV1ToV2AtRestProgress) => void;
  /** Test-only: inject local storage (defaults to client vault storage). */
  localStorageForTests?: VaultStorage;
  /** Test-only: inject hosted storage (defaults to HostedCasVaultStorage). */
  hostedStorageForTests?: VaultStorage;
  /** Test-only: abort after N successful upgrades (simulates mid-flight crash). */
  interruptAfterUpgradesForTests?: number;
};

function flipSchemaMarkerForUser(userId: string): void {
  const driver = getAccountScopedStorageDriver(userId);
  if (!driver) {
    throw new Error("vault_note_cipher_schema_flip_requires_account_scope");
  }
  writeNoteCipherSchemaVersion(driver, 2);
}

export function readNoteCipherSchemaVersionForUser(userId: string): 1 | 2 {
  const driver = getAccountScopedStorageDriver(userId);
  if (!driver) return 1;
  return readNoteCipherSchemaVersion(driver);
}

export async function countV1EnvelopesAtRestForMigration(
  userId: string,
  hostedEncryptionEnabled: boolean,
  options?: {
    localStorageForTests?: VaultStorage;
    hostedStorageForTests?: VaultStorage;
  },
): Promise<AtRestV1EnvelopeCounts> {
  const localStorage = options?.localStorageForTests ?? getClientVaultStorage();
  const local = await countV1EnvelopesAtRest(localStorage, userId);
  if (!hostedEncryptionEnabled) {
    return { local, hosted: { heads: 0, revisions: 0, total: 0 }, total: local.total };
  }
  const hostedStorage =
    options?.hostedStorageForTests ?? new HostedCasVaultStorage(userId);
  const hosted = await countV1EnvelopesAtRest(hostedStorage, userId);
  return { local, hosted, total: local.total + hosted.total };
}

function mergeProgress(
  local: UpgradeV1ToV2Progress,
  hosted: UpgradeV1ToV2Progress | null,
): UpgradeV1ToV2AtRestProgress {
  if (!hosted) {
    return { ...local, local };
  }
  return {
    upgraded: local.upgraded + hosted.upgraded,
    skipped: local.skipped + hosted.skipped,
    errors: local.errors + hosted.errors,
    conflicts: local.conflicts + hosted.conflicts,
    remainingV1: local.remainingV1 + hosted.remainingV1,
    dataComplete: local.dataComplete && hosted.dataComplete,
    // Combined complete is decided by the caller after schema flip.
    complete: false,
    local,
    hosted,
  };
}

function finalizeCombinedProgress(
  userId: string,
  merged: UpgradeV1ToV2AtRestProgress,
  flipSchemaOnComplete: boolean,
): UpgradeV1ToV2AtRestProgress {
  if (!merged.dataComplete || merged.errors > 0 || merged.remainingV1 > 0) {
    return { ...merged, complete: false };
  }
  if (!flipSchemaOnComplete) {
    return { ...merged, complete: false };
  }
  flipSchemaMarkerForUser(userId);
  return { ...merged, complete: true };
}

/**
 * Production entry for leftover V1→V2 envelope upgrade (local + optional hosted).
 * Crypto stays client-side; hosted CAS only exchanges ciphertext.
 */
export async function runUpgradeV1EnvelopesToV2AtRest(
  userId: string,
  options?: RunUpgradeV1EnvelopesToV2Options,
): Promise<UpgradeV1ToV2AtRestProgress> {
  const sessionApi = getVaultKeySession();
  if (!sessionApi.isEncryptionEnabled()) {
    throw new Error("vault_v1_v2_upgrade_requires_encryption");
  }
  if (!sessionApi.isUnlocked()) {
    throw new Error("vault_v1_v2_upgrade_requires_unlock");
  }
  if (sessionApi.hasPendingKeyRotation()) {
    throw new Error("vault_v1_v2_upgrade_blocked_by_pending_rotation");
  }

  const epochAtStart = sessionApi.getCryptoEpoch();
  const session = sessionApi.requireUnlocked();
  const localStorage = options?.localStorageForTests ?? getClientVaultStorage();
  const hostedEnabled = options?.hostedEncryptionEnabled === true;
  const flipSchemaOnComplete = options?.flipSchemaOnComplete !== false;

  const local = await upgradeV1EnvelopesToV2({
    storage: localStorage,
    userId,
    session,
    onProgress: (localProgress) => {
      options?.onProgress?.({
        ...localProgress,
        complete: false,
        local: localProgress,
      });
    },
    // Schema flip only after every plane finishes (including hosted when enabled).
    interruptAfterUpgradesForTests: options?.interruptAfterUpgradesForTests,
  });

  if (sessionApi.getCryptoEpoch() !== epochAtStart || !sessionApi.isUnlocked()) {
    return {
      ...local,
      complete: false,
      local,
    };
  }

  if (!hostedEnabled) {
    return finalizeCombinedProgress(userId, { ...local, local }, flipSchemaOnComplete);
  }

  const hostedStorage =
    options?.hostedStorageForTests ?? new HostedCasVaultStorage(userId);
  const hostedBudget =
    options?.interruptAfterUpgradesForTests == null
      ? undefined
      : Math.max(0, options.interruptAfterUpgradesForTests - local.upgraded);

  const hosted = await upgradeV1EnvelopesToV2({
    storage: hostedStorage,
    userId,
    session: sessionApi.requireUnlocked(),
    onProgress: (hostedProgress) => {
      options?.onProgress?.(mergeProgress(local, hostedProgress));
    },
    interruptAfterUpgradesForTests: hostedBudget,
  });

  const merged = mergeProgress(local, hosted);
  if (sessionApi.getCryptoEpoch() !== epochAtStart || !sessionApi.isUnlocked()) {
    return { ...merged, complete: false };
  }

  return finalizeCombinedProgress(userId, merged, flipSchemaOnComplete);
}
