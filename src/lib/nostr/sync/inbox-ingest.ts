import type { Event } from "nostr-tools";
import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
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

export async function resolveHeadForIngest(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
): Promise<NoteHead | null> {
  const byId = await storage.getNoteHeadById(userId, revision.noteId);
  if (byId && !byId.deleted) return byId;

  const byPath = await storage.getNoteHead(userId, revision.path);
  if (byPath && !byPath.deleted && byPath.noteId === revision.noteId) return byPath;

  const fromPath = revision.meta?.fromPath;
  if (typeof fromPath === "string" && fromPath.length > 0) {
    const fromHead = await storage.getNoteHead(userId, normalizeVaultPath(fromPath));
    if (fromHead && !fromHead.deleted && fromHead.noteId === revision.noteId) return fromHead;
  }
  return byPath && !byPath.deleted ? byPath : null;
}

/** Apply a remote revision when it extends the current head (linear). Otherwise archive only. */
export async function ingestRemoteRevision(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
): Promise<"applied" | "stored" | "duplicate"> {
  const existing = await storage.getRevision(userId, revision.revisionId);
  if (existing) {
    const head = await resolveHeadForIngest(storage, userId, revision);
    if (head?.currentRevisionId === revision.revisionId) {
      return "duplicate";
    }
    const graphHead = await storage.getNoteHeadById(userId, revision.noteId);
    if (graphHead?.deleted && graphHead.currentRevisionId === revision.revisionId) {
      return "duplicate";
    }
    if (
      !head &&
      revision.operation !== "create" &&
      graphHead &&
      !graphHead.deleted &&
      graphHead.currentRevisionId === revision.revisionId
    ) {
      return "duplicate";
    }
  }

  const currentHead = await resolveHeadForIngest(storage, userId, revision);
  const parents = revisionParentIds(currentHead);
  const parentsMatch =
    parents.length === revision.parentRevisionIds.length &&
    parents.every((id, index) => id === revision.parentRevisionIds[index]);

  if (revision.operation === "delete") {
    if (currentHead && parentsMatch) {
      await storage.applySyncedRevision(userId, revision);
      return "applied";
    }
    await storage.storeOrphanRevision(userId, revision);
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

  await storage.storeOrphanRevision(userId, revision);
  return "stored";
}