import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import {
  readLocalRelaySettings,
  type RelaySettingsDriver,
  type RelaySettingsV1,
} from "@/lib/nostr/relay/relay-settings";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import { ensureLocalVaultId, readLocalVaultId } from "@/lib/nostr/relay/local-vault-id";
import { SyncOutboxStorage } from "./outbox-storage";
import { createSimplePoolPublisher, type RelayPublisher } from "./relay-publisher";
import {
  enqueueRevisionOutbox,
  flushDueOutbox,
  flushOutboxEntry,
} from "./outbox-engine";
import { decryptRevisionEvent, ingestRemoteRevision } from "./inbox-ingest";

type VaultIdDriver = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

let sharedOutbox: SyncOutboxStorage | null = null;
let activePublisher: RelayPublisher | null = null;

export function getSyncOutboxStorage(
  factory: Pick<IDBFactory, "open"> = globalThis.indexedDB,
  dbName?: string,
): SyncOutboxStorage {
  if (!sharedOutbox) {
    sharedOutbox = new SyncOutboxStorage(factory, dbName);
  }
  return sharedOutbox;
}

export function resetSyncCoordinatorForTests(): void {
  activePublisher?.destroy();
  activePublisher = null;
  sharedOutbox = null;
}

export function resolveVaultIdForSync(
  driver: VaultIdDriver | null =
    typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null,
): string | null {
  const session = getVaultKeySession();
  const unlocked = session.getUnlocked();
  if (unlocked?.vaultId) return unlocked.vaultId;
  const wrapped = session.getWrappedRecord();
  if (wrapped?.vaultId) return wrapped.vaultId;
  if (driver && typeof driver.getItem === "function") {
    return readLocalVaultId(driver) ?? ensureLocalVaultId(driver);
  }
  return null;
}

export async function onRevisionCommittedForSync(input: {
  userId: string;
  revision: NoteRevision;
  signer: NostrSigner | null;
  settings: RelaySettingsV1;
  outbox?: SyncOutboxStorage;
  factory?: Pick<IDBFactory, "open">;
}): Promise<void> {
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return;
  if (!input.signer) return;
  const vaultId = resolveVaultIdForSync(
    typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null,
  );
  if (!vaultId) return;

  const outbox = input.outbox ?? getSyncOutboxStorage(input.factory);
  await enqueueRevisionOutbox({
    outbox,
    userId: input.userId,
    vaultId,
    revisionId: input.revision.revisionId,
    relayUrls: input.settings.relayUrls,
  });

  const pubkey = await input.signer.getPublicKey();
  const publisher =
    activePublisher ??
    createSimplePoolPublisher({ relayUrls: input.settings.relayUrls, signer: input.signer });
  activePublisher = publisher;

  await flushOutboxEntry({
    outbox,
    publisher,
    signer: input.signer,
    authorPubkeyHex: pubkey,
    settings: input.settings,
    userId: input.userId,
    revision: input.revision,
    vaultId,
  });
}

export async function flushRelayOutboxNow(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  outbox?: SyncOutboxStorage;
}): Promise<void> {
  const vaultId = resolveVaultIdForSync(
    typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null,
  );
  if (!vaultId) throw new Error("vault_id_unavailable");
  const outbox = input.outbox ?? getSyncOutboxStorage();
  const pubkey = await input.signer.getPublicKey();
  const publisher =
    activePublisher ??
    createSimplePoolPublisher({ relayUrls: input.settings.relayUrls, signer: input.signer });
  activePublisher = publisher;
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
}

export async function pullRevisionsFromRelays(input: {
  userId: string;
  signer: NostrSigner;
  settings: RelaySettingsV1;
  storage: RevisionCapableVaultStorage;
  since?: number;
}): Promise<number> {
  if (!input.settings.syncEnabled || input.settings.relayUrls.length === 0) return 0;
  if (!isRevisionCapableStorage(input.storage)) return 0;
  const vaultId = resolveVaultIdForSync(
    typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null,
  );
  if (!vaultId) return 0;

  const pubkey = await input.signer.getPublicKey();
  const publisher = createSimplePoolPublisher({
    relayUrls: input.settings.relayUrls,
    signer: input.signer,
  });
  try {
    const events = await publisher.queryEvents(input.settings.relayUrls, {
      kinds: [OXMEM_KIND_REVISION],
      authors: [pubkey],
      since: input.since,
    });
    let ingested = 0;
    for (const event of events) {
      const revision = await decryptRevisionEvent({
        signer: input.signer,
        authorPubkeyHex: pubkey,
        event,
        expectedVaultId: vaultId,
      });
      const result = await ingestRemoteRevision(input.storage, input.userId, revision);
      if (result !== "duplicate") ingested += 1;
    }
    return ingested;
  } finally {
    publisher.destroy();
  }
}

export function readClientRelaySettings(
  driver: RelaySettingsDriver = globalThis.localStorage,
): RelaySettingsV1 {
  return readLocalRelaySettings(driver);
}