import {
  countUnencryptedAtRest,
  encryptExistingPlaintextAtRest,
  purgePlaintextRevisionsOnStorage,
  type EncryptExistingVaultProgress,
} from "@/lib/crypto/note-migration";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { getClientVaultStorage } from "./local-storage";

export type { EncryptExistingVaultProgress, UnencryptedAtRestCounts } from "@/lib/crypto/note-migration";
export { countUnencryptedAtRest } from "@/lib/crypto/note-migration";

export async function runEncryptExistingVaultAtRest(
  userId: string,
  onProgress?: (progress: EncryptExistingVaultProgress) => void,
): Promise<EncryptExistingVaultProgress> {
  const session = getVaultKeySession().requireUnlocked();
  return encryptExistingPlaintextAtRest({
    storage: getClientVaultStorage(),
    userId,
    session,
    onProgress,
  });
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