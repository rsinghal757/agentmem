import { SimplePool, type AbstractSimplePool } from "nostr-tools/pool";
import { makeAuthEvent } from "nostr-tools/nip42";
import type { Event, VerifiedEvent, EventTemplate } from "nostr-tools";
import { normalizeURL } from "nostr-tools/utils";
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
  const relays = [...input.relayUrls];
  const relayAllowlist = new Set(relays.map((url) => normalizeURL(url)));

  const onauth = async (template: EventTemplate) => input.signer.signEvent(template);

  type PoolAuthOptions = ConstructorParameters<typeof AbstractSimplePool>[0];
  const pool = new SimplePool({
    automaticallyAuth: (relayURL: string) =>
      relayAllowlist.has(normalizeURL(relayURL)) ? onauth : null,
  } as PoolAuthOptions);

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
      return pool.querySync(relayUrls, filter, {
        maxWait: 8_000,
        onauth,
      } as Parameters<SimplePool["querySync"]>[2] & { onauth: typeof onauth });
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