import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { EventTemplate } from "nostr-tools";
import * as nip44 from "nostr-tools/nip44";
import type { WindowNostr } from "nostr-tools/nip07";

const originalWindow = globalThis.window;

describe("Nip07NostrSigner", () => {
  beforeEach(() => {
    const secret = generateSecretKey();
    const pubkey = getPublicKey(secret);
    const peer = getPublicKey(generateSecretKey());
    const nostr: WindowNostr = {
      getPublicKey: async () => pubkey,
      signEvent: async (event: EventTemplate) =>
        finalizeEvent(event, secret),
      nip44: {
        encrypt: async (peerPubkey, plaintext) => {
          const key = nip44.getConversationKey(secret, peerPubkey);
          return nip44.encrypt(plaintext, key);
        },
        decrypt: async (peerPubkey, ciphertext) => {
          const key = nip44.getConversationKey(secret, peerPubkey);
          return nip44.decrypt(ciphertext, key);
        },
      },
    };

    Object.assign(globalThis, {
      window: { nostr },
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  test("nip44 round-trip via extension hooks", async () => {
    const { Nip07NostrSigner } = await import("./nip07-signer");
    const signer = new Nip07NostrSigner();
    const peer = getPublicKey(generateSecretKey());
    const ciphertext = await signer.nip44Encrypt(peer, "hello from extension");
    const plaintext = await signer.nip44Decrypt(peer, ciphertext);
    expect(plaintext).toBe("hello from extension");
  });
});