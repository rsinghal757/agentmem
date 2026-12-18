"use client";

import { getActiveAccountUserId } from "@/lib/account/account-scope";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import {
  fetchHostedEncryptionPolicy,
  type HostedPolicySyncResult,
} from "./hosted-encryption-policy";
import {
  countV1EnvelopesAtRestForMigration,
  readNoteCipherSchemaVersionForUser,
  runUpgradeV1EnvelopesToV2AtRest,
  type RunUpgradeV1EnvelopesToV2Options,
  type UpgradeV1ToV2AtRestProgress,
} from "./upgrade-v1-envelopes-at-rest";
import type { VaultStorage } from "@/types/vault";

export type V1V2MigrationPhase =
  | "idle"
  | "checking"
  | "running"
  | "complete"
  | "partial"
  | "error"
  | "skipped";

export type V1V2MigrationRuntimeSnapshot = {
  phase: V1V2MigrationPhase;
  userId: string | null;
  progress: UpgradeV1ToV2AtRestProgress | null;
  error: string | null;
  skipReason: string | null;
  updatedAt: number | null;
};

const IDLE_SNAPSHOT: V1V2MigrationRuntimeSnapshot = {
  phase: "idle",
  userId: null,
  progress: null,
  error: null,
  skipReason: null,
  updatedAt: null,
};

let snapshot: V1V2MigrationRuntimeSnapshot = { ...IDLE_SNAPSHOT };
const listeners = new Set<(next: V1V2MigrationRuntimeSnapshot) => void>();

let lifecycleGeneration = 0;
let inFlight: Promise<void> | null = null;

let interruptAfterUpgradesForTests: number | undefined;
let localStorageForTests: VaultStorage | undefined;
let hostedStorageForTests: VaultStorage | undefined;
let hostedEncryptionEnabledForTests: boolean | undefined;
let hostedEncryptionPolicyFetcherForTests:
  | (() => Promise<HostedPolicySyncResult>)
  | undefined;

export function readV1V2MigrationRuntimeSnapshot(): V1V2MigrationRuntimeSnapshot {
  return {
    ...snapshot,
    progress: snapshot.progress ? { ...snapshot.progress } : null,
  };
}

export function subscribeV1V2MigrationRuntime(
  listener: (next: V1V2MigrationRuntimeSnapshot) => void,
): () => void {
  listeners.add(listener);
  listener(readV1V2MigrationRuntimeSnapshot());
  return () => listeners.delete(listener);
}

function emit(): void {
  const next = readV1V2MigrationRuntimeSnapshot();
  for (const listener of listeners) {
    listener(next);
  }
}

function patchRuntime(
  patch: Partial<V1V2MigrationRuntimeSnapshot>,
): V1V2MigrationRuntimeSnapshot {
  snapshot = {
    ...snapshot,
    ...patch,
    progress:
      patch.progress === undefined
        ? snapshot.progress
        : patch.progress
          ? { ...patch.progress }
          : null,
    updatedAt: Date.now(),
  };
  emit();
  return readV1V2MigrationRuntimeSnapshot();
}

export function resetV1V2MigrationRuntimeForTests(): void {
  lifecycleGeneration += 1;
  inFlight = null;
  interruptAfterUpgradesForTests = undefined;
  localStorageForTests = undefined;
  hostedStorageForTests = undefined;
  hostedEncryptionEnabledForTests = undefined;
  hostedEncryptionPolicyFetcherForTests = undefined;
  snapshot = { ...IDLE_SNAPSHOT };
  listeners.clear();
}

export function setV1V2MigrationInterruptAfterForTests(n: number | null): void {
  interruptAfterUpgradesForTests = n ?? undefined;
}

export function setV1V2MigrationStorageForTests(options: {
  localStorage?: VaultStorage | null;
  hostedStorage?: VaultStorage | null;
  hostedEncryptionEnabled?: boolean | null;
  /** Injected policy fetch for tests (avoids globalThis.fetch / mock.module pollution). */
  hostedEncryptionPolicyFetcher?: (() => Promise<HostedPolicySyncResult>) | null;
}): void {
  localStorageForTests = options.localStorage ?? undefined;
  hostedStorageForTests = options.hostedStorage ?? undefined;
  hostedEncryptionEnabledForTests =
    options.hostedEncryptionEnabled === null || options.hostedEncryptionEnabled === undefined
      ? undefined
      : options.hostedEncryptionEnabled;
  hostedEncryptionPolicyFetcherForTests =
    options.hostedEncryptionPolicyFetcher === null ||
    options.hostedEncryptionPolicyFetcher === undefined
      ? undefined
      : options.hostedEncryptionPolicyFetcher;
}

function buildRunOptions(): RunUpgradeV1EnvelopesToV2Options {
  return {
    localStorageForTests,
    hostedStorageForTests,
    interruptAfterUpgradesForTests,
  };
}

async function resolveHostedEncryptionEnabled(): Promise<{
  enabled: boolean;
  policyUnknown: boolean;
  policyError: string | null;
}> {
  if (hostedEncryptionEnabledForTests !== undefined) {
    return {
      enabled: hostedEncryptionEnabledForTests,
      policyUnknown: false,
      policyError: null,
    };
  }
  // Accountless local-guest vaults never authorize hosted storage; a 401 must not
  // block local V1→V2 schema completion (treat hosted as definitively disabled).
  const activeUserId = getActiveAccountUserId();
  if (
    typeof activeUserId === "string" &&
    activeUserId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)
  ) {
    return {
      enabled: false,
      policyUnknown: false,
      policyError: null,
    };
  }
  const policy = hostedEncryptionPolicyFetcherForTests
    ? await hostedEncryptionPolicyFetcherForTests()
    : await fetchHostedEncryptionPolicy();
  if (!policy.ok) {
    return {
      enabled: false,
      policyUnknown: true,
      policyError: policy.message || "hosted_encryption_policy_unavailable",
    };
  }
  return {
    enabled: policy.state.atRestEncryptionEnabled === true,
    policyUnknown: false,
    policyError: null,
  };
}

/**
 * Detect remaining V1 envelopes and resume upgrade when the vault is unlocked.
 * Safe across reloads / unlocks / repeated calls (idempotent CAS + skip of v2).
 */
export async function resumeV1V2MigrationIfNeeded(
  userId: string,
): Promise<V1V2MigrationRuntimeSnapshot> {
  const session = getVaultKeySession();
  if (!session.isEncryptionEnabled()) {
    return patchRuntime({
      phase: "skipped",
      userId,
      progress: null,
      error: null,
      skipReason: "encryption_disabled",
    });
  }
  if (!session.isUnlocked()) {
    return patchRuntime({
      phase: "skipped",
      userId,
      progress: null,
      error: null,
      skipReason: "vault_locked",
    });
  }
  if (session.hasPendingKeyRotation()) {
    return patchRuntime({
      phase: "skipped",
      userId,
      progress: null,
      error: null,
      skipReason: "pending_key_rotation",
    });
  }
  if (getActiveAccountUserId() !== userId) {
    return patchRuntime({
      phase: "skipped",
      userId,
      progress: null,
      error: null,
      skipReason: "account_mismatch",
    });
  }

  patchRuntime({
    phase: "checking",
    userId,
    error: null,
    skipReason: null,
  });

  // Policy resolve, initial V1 scan, and upgrade all share one error boundary so a
  // hosted file/revision scan failure never leaves the runtime stuck at `checking`
  // (Settings disables Resume while phase is checking/running).
  try {
    const hostedPolicy = await resolveHostedEncryptionEnabled();
    const hostedEncryptionEnabled = hostedPolicy.enabled;

    if (getActiveAccountUserId() !== userId || !session.isUnlocked()) {
      return patchRuntime({
        phase: "skipped",
        userId,
        progress: null,
        error: null,
        skipReason: "session_changed_during_check",
      });
    }

    const counts = await countV1EnvelopesAtRestForMigration(userId, hostedEncryptionEnabled, {
      localStorageForTests,
      hostedStorageForTests,
    });
    const schemaVersion = readNoteCipherSchemaVersionForUser(userId);
    if (counts.total === 0 && schemaVersion === 2 && !hostedPolicy.policyUnknown) {
      return patchRuntime({
        phase: "complete",
        userId,
        progress: {
          upgraded: 0,
          skipped: 0,
          errors: 0,
          conflicts: 0,
          remainingV1: 0,
          dataComplete: true,
          complete: true,
        },
        error: null,
        skipReason: null,
      });
    }

    const epochAtStart = session.getCryptoEpoch();
    patchRuntime({
      phase: "running",
      userId,
      error: null,
      skipReason: null,
    });

    const progress = await runUpgradeV1EnvelopesToV2AtRest(userId, {
      ...buildRunOptions(),
      hostedEncryptionEnabled,
      // Never flip/complete while hosted policy is unconfirmed (offline / network).
      flipSchemaOnComplete: !hostedPolicy.policyUnknown,
      onProgress: (next) => {
        patchRuntime({
          phase: "running",
          userId,
          progress: next,
          error: null,
          skipReason: null,
        });
      },
    });

    if (
      getActiveAccountUserId() !== userId ||
      session.getCryptoEpoch() !== epochAtStart ||
      !session.isUnlocked()
    ) {
      return patchRuntime({
        phase: "partial",
        userId,
        progress: { ...progress, complete: false },
        error: "session_changed_during_migration",
        skipReason: null,
      });
    }

    if (
      progress.complete &&
      progress.errors === 0 &&
      progress.remainingV1 === 0 &&
      !hostedPolicy.policyUnknown
    ) {
      return patchRuntime({
        phase: "complete",
        userId,
        progress,
        error: null,
        skipReason: null,
      });
    }

    return patchRuntime({
      phase: progress.errors > 0 ? "error" : "partial",
      userId,
      progress: { ...progress, complete: false },
      error:
        progress.errors > 0
          ? `v1_v2_upgrade_integrity_errors:${progress.errors}`
          : hostedPolicy.policyUnknown
            ? hostedPolicy.policyError ?? "hosted_encryption_policy_unavailable"
            : progress.remainingV1 > 0
              ? `v1_envelopes_remaining:${progress.remainingV1}`
              : "v1_v2_upgrade_incomplete",
      skipReason: null,
    });
  } catch (cause) {
    return patchRuntime({
      phase: "error",
      userId,
      progress: snapshot.progress,
      error: cause instanceof Error ? cause.message : "v1_v2_upgrade_failed",
      skipReason: null,
    });
  }
}

async function runLifecycleKick(userId: string, generation: number): Promise<void> {
  if (generation !== lifecycleGeneration) return;
  await resumeV1V2MigrationIfNeeded(userId);
}

/**
 * Ordinary production lifecycle entry: after unlock / account bind, detect and
 * resume leftover V1→V2 migration automatically.
 */
export function ensureV1V2MigrationLifecycle(userId: string): () => void {
  const generation = ++lifecycleGeneration;
  const kick = () => {
    if (generation !== lifecycleGeneration) return;
    if (inFlight) {
      void inFlight.then(() => {
        if (generation !== lifecycleGeneration) return;
        inFlight = runLifecycleKick(userId, generation).finally(() => {
          if (generation === lifecycleGeneration) inFlight = null;
        });
      });
      return;
    }
    inFlight = runLifecycleKick(userId, generation).finally(() => {
      if (generation === lifecycleGeneration) inFlight = null;
    });
  };
  kick();
  return () => {
    if (generation === lifecycleGeneration) {
      lifecycleGeneration += 1;
    }
  };
}

export function stopV1V2MigrationLifecycle(): void {
  lifecycleGeneration += 1;
}
