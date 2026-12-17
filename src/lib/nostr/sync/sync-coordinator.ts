import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import { getActiveAccountStorageDriver } from "@/lib/account/account-scope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  readLocalRelaySettings,
  type RelaySettingsDriver,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import {
  deriveSyncVaultIdFromPubkey,
  readLocalVaultId,
  writeLocalVaultId,
} from "@/lib/nostr/relay/local-vault-id";
import { SyncOutboxStorage } from "./outbox-storage";
import { createSimplePoolPublisher, type RelayPublisher } from "./relay-publisher";
import {
  enqueueRevisionOutbox,
  flushDueOutbox,
  flushOutboxEntry,
} from "./outbox-engine";
import {
  backfillRelayOutboxAncestors,
  enqueueMissingAncestorsForNote,
} from "./ancestor-outbox-backfill";
import { decryptRevisionEvent } from "./inbox-ingest";
import { readRevisionVaultTag } from "@/lib/nostr/relay/event-validator";
import { ingestRevisionBatch } from "./inbox-batch";
import { scheduleOutboxRetryAfterBackoff } from "./outbox-retry-scheduler";
import { getSyncCursorStorage, resetSyncCursorStorageForTests } from "./sync-cursor-storage";
import { resetRelaySyncRuntimeForTests } from "./sync-runtime-state";
import { withOutboxFlushLock } from "./outbox-flush-lock";
import {
  earliestOutboxRetryAt,
  refreshRelaySyncOutboxRuntime,
} from "./outbox-runtime";

type VaultIdDriver = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

let sharedOutbox: SyncOutboxStorage | null = null;
let activePublisher: RelayPublisher | null = null;
let activePublisherKey: string | null = null;

export function getSyncOutboxStorage(
  factory: Pick<IDBFactory, "open"> = globalThis.indexedDB,
  dbName?: string,
): SyncOutboxStorage {
  if (!sharedOutbox) {
    sharedOutbox = new SyncOutboxStorage(factory, dbName);
  }
  return sharedOutbox;
}

export function destroyRelayPublishersForAccountTeardown(): void {
  activePublisher?.destroy();
  activePublisher = null;
  activePublisherKey = null;
}

export function resetSyncCoordinatorForTests(): void {
  destroyRelayPublishersForAccountTeardown();
  sharedOutbox = null;
  resetSyncCursorStorageForTests();
  resetRelaySyncRuntimeForTests();
}

function resolveVaultIdDriver(): VaultIdDriver | null {
  const scoped = getActiveAccountStorageDriver();
  if (scoped) return scoped;
  // Tests that pass an explicit driver to reconcileSyncVaultIdentity still work;
  // production paths bind account scope first.
  return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
}

/** Encryption vault id when enabled; otherwise null until a signer is available. */
export function resolveEncryptionVaultIdForSync(): string | null {
  const session = getVaultKeySession();
  const unlocked = session.getUnlocked();
  if (unlocked?.vaultId) return unlocked.vaultId;
  const wrapped = session.getWrappedRecord();
  if (wrapped?.vaultId) return wrapped.vaultId;
  return null;
}

/** @deprecated Use {@link resolveVaultIdForSyncWithSigner} for publish/pull paths. */
export function resolveVaultIdForSync(driver: VaultIdDriver | null = resolveVaultIdDriver()): string | null {
  if (driver && typeof driver.getItem === "function") {
    return readLocalVaultId(driver);
  }
  return null;
}

export async function resolveVaultIdForSyncWithSigner(
  signer: NostrSigner | null | undefined,
  _driver: VaultIdDriver | null = resolveVaultIdDriver(),
): Promise<string | null> {
  if (!signer) return null;
  const pubkey = await signer.getPublicKey();
  return await deriveSyncVaultIdFromPubkey(pubkey);
}

/** Reconcile local vault id with encryption or signer-derived identity (rekeys outbox rows). */
export async function reconcileSyncVaultIdentity(input: {
  userId: string;
  outbox: SyncOutboxStorage;
  driver?: VaultIdDriver | null;
  signer?: NostrSigner | null;
}): Promise<string | null> {
  const driver = input.driver ?? resolveVaultIdDriver();
  if (!driver || !input.signer) return null;
  const pubkey = await input.signer.getPublicKey();
  const canonical = await deriveSyncVaultIdFromPubkey(pubkey);
  const stored = readLocalVaultId(driver);
  if (stored && stored !== canonical) {
    await input.outbox.rekeyVaultId(input.userId, stored, canonical);
    await getSyncCursorStorage().clearCursorsForVaultRekey({
      userId: input.userId,
      fromVaultId: stored,
      toVaultId: canonical,
    });
  }
  writeLocalVaultId(driver, canonical);
  return canonical;
}

async function resolveRelayPublisher(
  relayUrls: string[],
  signer: NostrSigner,
): Promise<RelayPublisher> {
  const pubkey = await signer.getPublicKey();
  const key = JSON.stringify({ pubkey, relays: [...relayUrls].sort() });
  if (activePublisher && activePublisherKey === key) {
    return activePublisher;
  }
  activePublisher?.destroy();
  activePublisher = createSimplePoolPublisher({ relayUrls, signer });
  activePublisherKey = key;
  return activePublisher;
}

export async function ensureSyncOutboxAncestors(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
  settings: RelaySettingsV1;
  outbox?: SyncOutboxStorage;
  noteId?: string;
  signer?: NostrSigner | null;
}): Promise<void> {
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return;
  const outbox = input.outbox ?? getSyncOutboxStorage();
  const vaultId = await reconcileSyncVaultIdentity({
    userId: input.userId,
    outbox,
    signer: input.signer,
  });
  if (!vaultId) return;
  if (input.noteId) {
    await enqueueMissingAncestorsForNote({
      userId: input.userId,
      noteId: input.noteId,
      storage: input.storage,
      outbox,
      vaultId,
      relayUrls: input.settings.relayUrls,
    });
    return;
  }
  await backfillRelayOutboxAncestors({
    userId: input.userId,
    storage: input.storage,
    outbox,
    vaultId,
    relayUrls: input.settings.relayUrls,
  });
}

async function scheduleRetryForRemainingOutbox(input: {
  userId: string;
  storage: RevisionCapableVaultStorage;
  outbox: SyncOutboxStorage;
}): Promise<void> {
  const now = Date.now();
  const earliest = await earliestOutboxRetryAt(input.userId, input.outbox, now);
  if (earliest == null) return;
  const delayMs = Math.max(1_000, earliest - now);
  scheduleOutboxRetryAfterBackoff({
    userId: input.userId,
    storage: input.storage,
    delayMs,
  });
}

export async function onRevisionCommittedForSync(input: {
  userId: string;
  revision: NoteRevision;
  signer: NostrSigner | null;
  settings: RelaySettingsV1;
  outbox?: SyncOutboxStorage;
  factory?: Pick<IDBFactory, "open">;
  storage?: RevisionCapableVaultStorage;
}): Promise<void> {
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return;
  if (!input.signer) return;

  const outbox = input.outbox ?? getSyncOutboxStorage(input.factory);
  const vaultId = await reconcileSyncVaultIdentity({
    userId: input.userId,
    outbox,
    signer: input.signer,
  });
  if (!vaultId) return;

  await withOutboxFlushLock(async ({ heldRealLock }) => {
    // Only safe under a real Web Lock: otherwise another concurrent flush may
    // still be publishing this row and immediate recovery would duplicate it.
    if (heldRealLock) {
      await outbox.recoverAbandonedPublishingRows(input.userId);
    }

    if (input.storage) {
      await enqueueMissingAncestorsForNote({
        userId: input.userId,
        noteId: input.revision.noteId,
        storage: input.storage,
        outbox,
        vaultId,
        relayUrls: input.settings.relayUrls,
      });
    }

    await enqueueRevisionOutbox({
      outbox,
      userId: input.userId,
      vaultId,
      revisionId: input.revision.revisionId,
      relayUrls: input.settings.relayUrls,
    });

    const pubkey = await input.signer!.getPublicKey();
    const publisher = await resolveRelayPublisher(input.settings.relayUrls, input.signer!);

    await flushOutboxEntry({
      outbox,
      publisher,
      signer: input.signer!,
      authorPubkeyHex: pubkey,
      settings: input.settings,
      userId: input.userId,
      revision: input.revision,
      vaultId,
    });

    const pending = await refreshRelaySyncOutboxRuntime(input.userId, outbox);
    if (pending > 0 && input.storage) {
      await scheduleRetryForRemainingOutbox({
        userId: input.userId,
        storage: input.storage,
        outbox,
      });
    }
  });
}

export async function flushRelayOutboxNow(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  outbox?: SyncOutboxStorage;
}): Promise<void> {
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return;
  const outbox = input.outbox ?? getSyncOutboxStorage();
  const vaultId = await reconcileSyncVaultIdentity({
    userId: input.userId,
    outbox,
    signer: input.signer,
  });
  if (!vaultId) return;

  await withOutboxFlushLock(async ({ heldRealLock }) => {
    // Only safe under a real Web Lock: otherwise another concurrent flush may
    // still be publishing this row and immediate recovery would duplicate it.
    if (heldRealLock) {
      await outbox.recoverAbandonedPublishingRows(input.userId);
    }
    await ensureSyncOutboxAncestors({
      userId: input.userId,
      storage: input.storage,
      settings: input.settings,
      outbox,
      signer: input.signer,
    });
    const pubkey = await input.signer.getPublicKey();
    const publisher = await resolveRelayPublisher(input.settings.relayUrls, input.signer);
    await flushDueOutbox({
      outbox,
      publisher,
      signer: input.signer,
      authorPubkeyHex: pubkey,
      settings: input.settings,
      userId: input.userId,
      vaultId,
      loadRevision: (revisionId) => input.storage.getRevision(input.userId, revisionId),
    });
    const pending = await refreshRelaySyncOutboxRuntime(input.userId, outbox);
    if (pending > 0) {
      await scheduleRetryForRemainingOutbox({
        userId: input.userId,
        storage: input.storage,
        outbox,
      });
    }
  });
}

export async function pullRevisionsFromRelays(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  since?: number;
}): Promise<{ ingested: number; appliedPaths: string[] }> {
  const empty = { ingested: 0, appliedPaths: [] as string[] };
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return empty;
  if (!isRevisionCapableStorage(input.storage)) return empty;

  const outbox = getSyncOutboxStorage();
  const vaultId = await reconcileSyncVaultIdentity({
    userId: input.userId,
    outbox,
    signer: input.signer,
  });
  if (!vaultId) return empty;

  const pubkey = await input.signer.getPublicKey();
  const publisher = await resolveRelayPublisher(input.settings.relayUrls, input.signer);
  const events = await publisher.queryEvents(input.settings.relayUrls, {
    kinds: [OXMEM_KIND_REVISION],
    authors: [pubkey],
    since: input.since,
  });
  const revisions: NoteRevision[] = [];
  let skippedForeignVault = 0;
  let skippedInvalidEvent = 0;
  for (const event of events) {
    const taggedVaultId = readRevisionVaultTag(event);
    if (!taggedVaultId) {
      skippedInvalidEvent += 1;
      continue;
    }
    if (taggedVaultId !== vaultId) {
      skippedForeignVault += 1;
      continue;
    }
    try {
      revisions.push(
        await decryptRevisionEvent({
          signer: input.signer,
          authorPubkeyHex: pubkey,
          event,
          expectedVaultId: vaultId,
        }),
      );
    } catch (error) {
      skippedInvalidEvent += 1;
      if (process.env.NODE_ENV !== "production") {
        console.warn("[relay-sync] skipped inbound revision event", {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  if (skippedForeignVault > 0 || skippedInvalidEvent > 0) {
    if (process.env.NODE_ENV !== "production") {
      console.info("[relay-sync] inbound event filter", {
        skippedForeignVault,
        skippedInvalidEvent,
        accepted: revisions.length,
      });
    }
  }
  const counts = await ingestRevisionBatch(input.storage, input.userId, revisions);
  return {
    ingested: counts.applied + counts.stored,
    appliedPaths: counts.appliedPaths,
  };
}

/**
 * Read relay settings from an explicit storage driver.
 * Callers must pass an account-scoped driver (`getAccountScopedStorageDriver`);
 * do not default to raw `globalThis.localStorage` (unscoped keys miss `::user:<id>` writes).
 */
export function readClientRelaySettings(
  driver: RelaySettingsDriver,
): RelaySettingsV1 {
  return readLocalRelaySettings(driver);
}