import type { EventTemplate } from "nostr-tools";
import type { NoteRevision } from "@/types/vault";
import type { NostrSigner } from "@/types/nostr-signer";
import {
  encryptOxmemPayload,
  revisionToOxmemPayload,
} from "@/lib/crypto/nip78-payload";
import {
  OXMEM_KIND_REVISION,
  OXMEM_TAG_NOTE,
  OXMEM_TAG_REVISION,
  OXMEM_TAG_VAULT,
  oxmemRevisionDTag,
} from "./constants";

export async function buildSignedRevisionEvent(input: {
  signer: NostrSigner;
  authorPubkeyHex: string;
  vaultId: string;
  revision: NoteRevision;
  created_at?: number;
}): Promise<{ event: Awaited<ReturnType<NostrSigner["signEvent"]>>; ciphertext: string }> {
  const payload = revisionToOxmemPayload({
    vaultId: input.vaultId,
    revisionId: input.revision.revisionId,
    noteId: input.revision.noteId,
    parentRevisionIds: input.revision.parentRevisionIds,
    operation: input.revision.operation,
    path: input.revision.path,
    markdown: input.revision.markdown,
    timestamp: input.revision.timestamp,
    meta: input.revision.meta,
  });
  const ciphertext = await encryptOxmemPayload(input.signer, input.authorPubkeyHex, payload);
  const template: EventTemplate = {
    kind: OXMEM_KIND_REVISION,
    created_at: input.created_at ?? Math.floor(Date.now() / 1000),
    tags: [
      ["d", oxmemRevisionDTag(input.revision.revisionId)],
      [OXMEM_TAG_VAULT, input.vaultId],
      [OXMEM_TAG_NOTE, input.revision.noteId],
      [OXMEM_TAG_REVISION, input.revision.revisionId],
    ],
    content: ciphertext,
  };
  const event = await input.signer.signEvent(template);
  return { event, ciphertext };
}

/** Ensures wire event has no cleartext private fields in tags or content. */
export function assertRevisionEventOpaque(
  event: EventTemplate | { content: string; tags: string[][] },
  forbiddenSubstrings: string[],
): void {
  const tagText = event.tags.map((tag) => tag.join(":")).join("|");
  for (const needle of forbiddenSubstrings) {
    if (!needle) continue;
    if (event.content.includes(needle)) {
      throw new Error("plaintext_leak_in_content");
    }
    if (tagText.includes(needle)) {
      throw new Error("plaintext_leak_in_tags");
    }
  }
}