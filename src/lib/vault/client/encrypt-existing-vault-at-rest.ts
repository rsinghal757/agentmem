import {
  countUnencryptedAtRest,
  encryptExistingPlaintextAtRest,
  purgePlaintextRevisionsOnStorage,
  type EncryptExistingVaultProgress,
  type UnencryptedAtRestCounts,
} from "@/lib/crypto/note-migration";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { getClientVaultStorage } from "./local-storage";
import { HostedCasVaultStorage } from "./hosted-cas-vault-storage";

export type { EncryptExistingVaultProgress, UnencryptedAtRestCounts } from "@/lib/crypto/note-migration";

export type AtRestUnencryptedCounts = {
  local: UnencryptedAtRestCounts;
  hosted: UnencryptedAtRestCounts;
  total: number;
};

export async function countUnencryptedAtRestForMigration(
  userId: string,
  hostedEncryptionEnabled: boolean,
): Promise<AtRestUnencryptedCounts> {
  const local = await countUnencryptedAtRest(getClientVaultStorage(), userId);
  if (!hostedEncryptionEnabled) {
    return { local, hosted: { heads: 0, revisions: 0, total: 0 }, total: local.total };
  }
  const hosted = await countUnencryptedAtRest(new HostedCasVaultStorage(userId), userId);
  return { local, hosted, total: local.total + hosted.total };
}

export async function runEncryptExistingVaultAtRest(
  userId: string,
  onProgress?: (progress: EncryptExistingVaultProgress) => void,
  options?: { hostedEncryptionEnabled?: boolean },
): Promise<EncryptExistingVaultProgress> {
  const session = getVaultKeySession().requireUnlocked();
  const local = await encryptExistingPlaintextAtRest({
    storage: getClientVaultStorage(),
    userId,
    session,
    onProgress,
  });

  if (!options?.hostedEncryptionEnabled) {
    return local;
  }

  const hosted = await encryptExistingPlaintextAtRest({
    storage: new HostedCasVaultStorage(userId),
    userId,
    session,
    onProgress: (hostedProgress) => {
      onProgress?.({
        ...local,
        encrypted: local.encrypted + hostedProgress.encrypted,
        skipped: local.skipped + hostedProgress.skipped,
        errors: local.errors + hostedProgress.errors,
        conflicts: local.conflicts + hostedProgress.conflicts,
        total: local.total + hostedProgress.total,
        local,
        hosted: hostedProgress,
      });
    },
  });

  return {
    ...local,
    encrypted: local.encrypted + hosted.encrypted,
    skipped: local.skipped + hosted.skipped,
    errors: local.errors + hosted.errors,
    conflicts: local.conflicts + hosted.conflicts,
    total: local.total + hosted.total,
    local,
    hosted,
  };
}

export async function purgeHostedPlaintextRevisions(_userId: string): Promise<number> {
  const local = await purgePlaintextRevisionsOnStorage(getClientVaultStorage(), _userId);
  if (typeof fetch === "undefined") {
    return local;
  }
  const response = await fetch("/api/vault/revisions/purge-plaintext", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(payload.error ?? "hosted_plaintext_purge_failed");
  }
  const data = (await response.json()) as { purged?: number };
  return (data.purged ?? 0) + local;
}