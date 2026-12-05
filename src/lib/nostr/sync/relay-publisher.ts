import { SimplePool } from "nostr-tools/pool";
import { makeAuthEvent } from "nostr-tools/nip42";
import type { Event, VerifiedEvent } from "nostr-tools";
import type { NostrSigner } from "@/types/nostr-signer";

export type RelayPublishAck = {
  relayUrl: string;
  ok: boolean;
  message: string;
};

export type RelayPublisher = {
  publish(event: VerifiedEvent, options?: { relayUrls?: string[] }): Promise<RelayPublishAck[]>;
  queryEvents(relays: string[], filter: Parameters<SimplePool["querySync"]>[1]): Promise<Event[]>;
  destroy(): void;
};

export function createSimplePoolPublisher(input: {
  relayUrls: string[];
  signer: NostrSigner;
}): RelayPublisher {
  const pool = new SimplePool();
  const relays = [...input.relayUrls];

  const onauth = async (template: Parameters<NostrSigner["signEvent"]>[0]) =>
    input.signer.signEvent(template);

  return {
    async publish(event: VerifiedEvent, options?: { relayUrls?: string[] }): Promise<RelayPublishAck[]> {
      const targetRelays = options?.relayUrls?.length ? [...options.relayUrls] : relays;
      const results = pool.publish(targetRelays, event, { onauth, maxWait: 8_000 });
      const acks = await Promise.all(
        results.map(async (resultPromise, index) => {
          const relayUrl = targetRelays[index]!;
          try {
            const message = await resultPromise;
            return { relayUrl, ok: true, message: String(message) };
          } catch (error) {
            return {
              relayUrl,
              ok: false,
              message: error instanceof Error ? error.message : String(error),
            };
          }
        }),
      );
      return acks;
    },
    async queryEvents(relayUrls, filter) {
      return pool.querySync(relayUrls, filter, { maxWait: 8_000 });
    },
    destroy() {
      pool.destroy();
    },
  };
}

/** Sign NIP-42 AUTH for a relay challenge (used by mock relay tests). */
export async function signRelayAuthChallenge(
  signer: NostrSigner,
  relayUrl: string,
  challenge: string,
): Promise<VerifiedEvent> {
  const template = makeAuthEvent(relayUrl, challenge);
  return signer.signEvent(template);
}