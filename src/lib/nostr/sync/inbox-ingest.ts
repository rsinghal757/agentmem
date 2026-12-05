import type { Event } from "nostr-tools";
import type { NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import { decryptOxmemPayload } from "@/lib/crypto/nip78-payload";
import { validateInboundRevisionEvent, extractRevisionTags } from "@/lib/nostr/relay/event-validator";
import { OXMEM_KIND_REVISION } from "@/lib/nostr/relay/constants";
import {
  createNoteRevision,
  revisionParentIds,
} from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";

export function payloadToNoteRevision(payload: {
  noteId: string;
  revisionId: string;
  parentRevisionIds: string[];
  operation: NoteRevision["operation"];
  path: string;
  markdown: string;
  timestamp: string;
  meta?: Record<string, unknown>;
}): NoteRevision {
  return createNoteRevision({
    noteId: payload.noteId,
    revisionId: payload.revisionId,
    parentRevisionIds: payload.parentRevisionIds,
    operation: payload.operation,
    path: normalizeVaultPath(payload.path),
    markdown: payload.markdown,
    timestamp: Date.parse(payload.timestamp),
    meta: payload.meta,
  });
}

export async function decryptRevisionEvent(input: {
  signer: NostrSigner;
  authorPubkeyHex: string;
  event: Event;
  expectedVaultId: string;
}): Promise<NoteRevision> {
  validateInboundRevisionEvent(input.event, input.authorPubkeyHex);
  const tags = extractRevisionTags(input.event);
  if (tags.vaultId !== input.expectedVaultId) {
    throw new Error("vault_mismatch");
  }
  const payload = await decryptOxmemPayload(
    input.signer,
    input.authorPubkeyHex,
    input.event.content,
  );
  if (payload.vaultId !== input.expectedVaultId) {
    throw new Error("vault_mismatch");
  }
  if (payload.revisionId !== tags.revisionId) {
    throw new Error("revision_tag_mismatch");
  }
  return payloadToNoteRevision(payload);
}

/**
 * Apply a remote revision when it extends the current head (linear). Otherwise store revision only.
 */
type RevisionArchiveStorage = RevisionCapableVaultStorage & {
  storeOrphanRevision?: (userId: string, revision: NoteRevision) => Promise<void>;
};

export async function ingestRemoteRevision(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
): Promise<"applied" | "stored" | "duplicate"> {
  const existing = await storage.getRevision(userId, revision.revisionId);
  if (existing) return "duplicate";

  const currentHead = await storage.getNoteHead(userId, revision.path);
  const parents = revisionParentIds(currentHead);
  const parentsMatch =
    parents.length === revision.parentRevisionIds.length &&
    parents.every((id, index) => id === revision.parentRevisionIds[index]);

  if (revision.operation === "delete") {
    if (currentHead && parentsMatch) {
      await storage.applySyncedRevision(userId, revision);
      return "applied";
    }
    await (storage as RevisionArchiveStorage).storeOrphanRevision?.(userId, revision);
    return "stored";
  }

  if (!currentHead && revision.operation === "create" && parentsMatch) {
    await storage.applySyncedRevision(userId, revision);
    return "applied";
  }

  if (currentHead && parentsMatch) {
    await storage.applySyncedRevision(userId, revision);
    return "applied";
  }

  await (storage as RevisionArchiveStorage).storeOrphanRevision?.(userId, revision);
  return "stored";
}