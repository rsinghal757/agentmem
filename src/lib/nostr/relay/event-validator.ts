import { verifyEvent } from "nostr-tools/pure";
import type { Event } from "nostr-tools";
import {
  OXMEM_KIND_REVISION,
  OXMEM_TAG_NOTE,
  OXMEM_TAG_REVISION,
  OXMEM_TAG_VAULT,
  oxmemRevisionDTag,
} from "./constants";

export function readRevisionVaultTag(event: Event): string | undefined {
  return event.tags.find((tag) => tag[0] === OXMEM_TAG_VAULT)?.[1];
}

export function extractRevisionTags(event: Event): {
  vaultId: string;
  noteId: string;
  revisionId: string;
} {
  const dTag = event.tags.find((t) => t[0] === "d")?.[1];
  const vaultId = event.tags.find((t) => t[0] === OXMEM_TAG_VAULT)?.[1];
  const noteId = event.tags.find((t) => t[0] === OXMEM_TAG_NOTE)?.[1];
  const revisionId = event.tags.find((t) => t[0] === OXMEM_TAG_REVISION)?.[1];
  if (!dTag || !vaultId || !noteId || !revisionId) {
    throw new Error("missing_opaque_tags");
  }
  if (dTag !== oxmemRevisionDTag(revisionId)) {
    throw new Error("d_tag_mismatch");
  }
  return { vaultId, noteId, revisionId };
}

export function validateInboundRevisionEvent(
  event: Event,
  expectedAuthorPubkeyHex: string,
): void {
  if (event.kind !== OXMEM_KIND_REVISION) {
    throw new Error("wrong_kind");
  }
  if (event.pubkey !== expectedAuthorPubkeyHex) {
    throw new Error("unauthorized_author");
  }
  if (!verifyEvent(event)) {
    throw new Error("invalid_signature");
  }
  extractRevisionTags(event);
}