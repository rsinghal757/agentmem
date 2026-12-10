import type { Event } from "nostr-tools";
import type { NoteHead, NoteRevision, RevisionCapableVaultStorage } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import { decryptOxmemPayload } from "@/lib/crypto/nip78-payload";
import { validateInboundRevisionEvent, extractRevisionTags } from "@/lib/nostr/relay/event-validator";
import {
  createNoteRevision,
  revisionParentIds,
} from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { destinationPathOccupiedByOtherNote } from "./sync-path-collision";
import {
  createIngestBatchAncestryCache,
  type IngestBatchAncestryCache,
  isRevisionInAppliedAncestryWithCache,
  recordAppliedRevisionInAncestryCache,
} from "./inbox-ingest-ancestry-cache";

export type { IngestBatchAncestryCache };
export { createIngestBatchAncestryCache };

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
  if (byId) return byId;

  const byPath = await storage.getNoteHead(userId, revision.path);
  if (byPath && byPath.noteId === revision.noteId) return byPath;

  const fromPath = revision.meta?.fromPath;
  if (typeof fromPath === "string" && fromPath.length > 0) {
    const fromHead = await storage.getNoteHead(userId, normalizeVaultPath(fromPath));
    if (fromHead && fromHead.noteId === revision.noteId) return fromHead;
  }
  return byPath && byPath.noteId === revision.noteId ? byPath : null;
}

function parentsMatchHead(
  currentHead: NoteHead | null,
  revision: NoteRevision,
): boolean {
  const parents = revisionParentIds(currentHead);
  return (
    parents.length === revision.parentRevisionIds.length &&
    parents.every((id, index) => id === revision.parentRevisionIds[index])
  );
}

export function revisionWouldApplyToHead(
  currentHead: NoteHead | null,
  revision: NoteRevision,
): boolean {
  const parentsMatch = parentsMatchHead(currentHead, revision);
  if (revision.operation === "delete") {
    return !!(currentHead && parentsMatch);
  }
  if (!currentHead && revision.operation === "create" && parentsMatch) {
    return true;
  }
  if (currentHead && parentsMatch) {
    return true;
  }
  return false;
}

function revisionAlreadyIntegrated(head: NoteHead | null, revision: NoteRevision): boolean {
  return head?.currentRevisionId === revision.revisionId;
}

async function revisionInAppliedAncestry(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
  head: NoteHead | null,
): Promise<boolean> {
  if (!head?.currentRevisionId) return false;
  if (head.currentRevisionId === revision.revisionId) return true;
  const revisions = await storage.listRevisions(userId, revision.noteId);
  const byId = new Map(revisions.map((row) => [row.revisionId, row]));
  let cursor: string | undefined = head.currentRevisionId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    if (cursor === revision.revisionId) return true;
    cursor = byId.get(cursor)?.parentRevisionIds[0];
  }
  return false;
}

/** Apply a remote revision when it extends the current head (linear). Otherwise archive only. */
export async function ingestRemoteRevision(
  storage: RevisionCapableVaultStorage,
  userId: string,
  revision: NoteRevision,
  options?: { ancestryCache?: IngestBatchAncestryCache },
): Promise<"applied" | "stored" | "duplicate"> {
  const existing = await storage.getRevision(userId, revision.revisionId);
  const currentHead = await resolveHeadForIngest(storage, userId, revision);

  if (existing) {
    if (revisionAlreadyIntegrated(currentHead, revision)) {
      return "duplicate";
    }
    if (!revisionWouldApplyToHead(currentHead, revision)) {
      const inAncestry = options?.ancestryCache
        ? await isRevisionInAppliedAncestryWithCache(
            options.ancestryCache,
            storage,
            userId,
            revision,
            currentHead,
          )
        : await revisionInAppliedAncestry(storage, userId, revision, currentHead);
      if (inAncestry) {
        return "duplicate";
      }
      return "stored";
    }
  }

  if (await destinationPathOccupiedByOtherNote(storage, userId, revision)) {
    if (existing) {
      return "duplicate";
    }
    await storage.storeOrphanRevision(userId, revision);
    return "stored";
  }

  if (revisionWouldApplyToHead(currentHead, revision)) {
    const outcome = await storage.applySyncedRevision(userId, revision);
    if (outcome === "applied" && options?.ancestryCache) {
      await recordAppliedRevisionInAncestryCache(
        options.ancestryCache,
        storage,
        userId,
        revision,
        currentHead,
      );
    }
    return outcome === "applied" ? "applied" : "stored";
  }

  await storage.storeOrphanRevision(userId, revision);
  return "stored";
}