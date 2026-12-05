import { describe, expect, test } from "bun:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { EventTemplate } from "nostr-tools";
import { OXMEM_KIND_REVISION, oxmemRevisionDTag } from "./constants";
import { validateInboundRevisionEvent } from "./event-validator";

describe("revision event validator", () => {
  test("rejects wrong author", () => {
    const secret = generateSecretKey();
    const other = generateSecretKey();
    const template: EventTemplate = {
      kind: OXMEM_KIND_REVISION,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ["d", oxmemRevisionDTag("rev-1")],
        ["k", "vault"],
        ["n", "note"],
        ["r", "rev-1"],
      ],
      content: "ciphertext",
    };
    const event = finalizeEvent(template, secret);
    expect(() => validateInboundRevisionEvent(event, getPublicKey(other))).toThrow(
      /unauthorized_author/,
    );
  });
});