import type { VaultStorage } from "@/types/vault";
import { readRawVaultBlob } from "@/lib/crypto/note-migration";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";

export type VaultAggregateReadResult =
  | { kind: "plaintext"; content: string }
  | { kind: "encrypted_locked" }
  | { kind: "missing" };

function isVaultLockedError(error: unknown): boolean {
  return error instanceof Error && error.name === "VaultLockedError";
}

/**
 * Read note content for list/search/graph aggregations without failing the whole batch
 * when the vault session is locked (encrypted notes → encrypted_locked, legacy plaintext ok).
 */
export async function readVaultNoteForAggregate(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<VaultAggregateReadResult> {
  try {
    const content = await storage.read(userId, path);
    if (content === null) return { kind: "missing" };
    return { kind: "plaintext", content };
  } catch (error) {
    if (isVaultLockedError(error)) {
      const raw = await readRawVaultBlob(storage, userId, path);
      if (raw && isEncryptedNoteEnvelope(raw)) {
        return { kind: "encrypted_locked" };
      }
    }
    throw error;
  }
}