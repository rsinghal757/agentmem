import type { RevisionCapableVaultStorage } from "@/types/vault";
import { getSyncCursorStorage, type SyncCursorStorage } from "./sync-cursor-storage";
import { getSyncOutboxStorage } from "./sync-coordinator";
import type { SyncOutboxStorage } from "./outbox-storage";
import { runRelaySyncCycle } from "./multi-device-sync";
import type { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import type { RelaySettingsV1 } from "@/lib/nostr/relay/relay-settings";

export type FailedOutboxEntrySummary = {
  revisionId: string;
  status: string;
  attemptCount: number;
  lastError?: string;
  relayAcks: Record<string, string>;
};

/** Reset per-relay hydration flags so the next cycle pulls full history (local edits preserved). */
export async function resetRelayHydrationCursors(
  input: {
    userId: string;
    vaultId: string;
  },
  deps?: { cursors?: SyncCursorStorage },
): Promise<void> {
  const storage = deps?.cursors ?? getSyncCursorStorage();
  await storage.resetHydrationForUserVault({
    userId: input.userId,
    vaultId: input.vaultId,
  });
}

export async function listFailedOutboxEntries(
  userId: string,
  deps?: { outbox?: SyncOutboxStorage },
): Promise<FailedOutboxEntrySummary[]> {
  const outbox = deps?.outbox ?? getSyncOutboxStorage();
  const rows = await outbox.listAllEntriesForUser(userId);
  return rows
    .filter((row) => row.status === "failed")
    .map((row) => ({
      revisionId: row.revisionId,
      status: row.status,
      attemptCount: row.attemptCount,
      lastError: row.lastError,
      relayAcks: row.relayAcks,
    }));
}

export async function retryFailedOutboxEntries(
  userId: string,
  deps?: { outbox?: SyncOutboxStorage },
): Promise<number> {
  const outbox = deps?.outbox ?? getSyncOutboxStorage();
  const rows = await outbox.listAllEntriesForUser(userId);
  let touched = 0;
  const now = Date.now();
  for (const row of rows) {
    if (row.status !== "failed") continue;
    const relayAcks = Object.fromEntries(
      Object.keys(row.relayAcks).map((url) => [url, "pending" as const]),
    ) as Record<string, import("./outbox-types").RelayAckState>;
    await outbox.updateEntry({
      ...row,
      status: "pending",
      relayAcks,
      nextAttemptAt: now,
      lastError: undefined,
      updatedAt: now,
    });
    touched += 1;
  }
  return touched;
}

export async function rebuildVaultFromRelays(input: {
  userId: string;
  vaultId: string;
  signer: MemoryNostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
}): Promise<void> {
  await resetRelayHydrationCursors({
    userId: input.userId,
    vaultId: input.vaultId,
  });
  await runRelaySyncCycle({
    userId: input.userId,
    signer: input.signer,
    settings: input.settings,
    storage: input.storage,
    forceFullHistory: true,
  });
}