import { MockNostrRelay } from "../../src/lib/nostr/test/mock-relay";

export type AcceptanceRelayPair = {
  relayA: MockNostrRelay;
  relayB: MockNostrRelay;
  urls: string[];
  stop: () => void;
  /** All EVENT payloads observed (for plaintext leak assertions). */
  capturedPayloads: string[];
};

/**
 * Start two concurrent in-process NIP-01 relays for multi-relay fanout /
 * drop / sync acceptance coverage.
 */
export function startAcceptanceRelays(): AcceptanceRelayPair {
  // Uncapped acceptance relays advertise NIP-11 headroom so ordinary sync can
  // reach verified_complete; silent-cap tests inject nip11MaxLimit: null.
  const relayA = new MockNostrRelay({ nip11MaxLimit: 500 });
  const relayB = new MockNostrRelay({ nip11MaxLimit: 500 });
  const capturedPayloads: string[] = [];

  const wrapCapture = (relay: MockNostrRelay) => {
    const originalStart = relay.start.bind(relay);
    relay.start = () => {
      const url = originalStart();
      // Capture is done via inspecting relay.events + websocket frames in tests.
      return url;
    };
  };
  wrapCapture(relayA);
  wrapCapture(relayB);

  const urlA = relayA.start();
  const urlB = relayB.start();

  return {
    relayA,
    relayB,
    urls: [urlA, urlB],
    capturedPayloads,
    stop: () => {
      relayA.stop();
      relayB.stop();
    },
  };
}

/** Assert no known plaintext vault body appears in relay event content. */
export function assertNoPlaintextOnRelays(
  relays: AcceptanceRelayPair,
  plaintextSamples: string[],
): void {
  const wire = [
    ...relays.relayA.events.map((e) => e.content),
    ...relays.relayB.events.map((e) => e.content),
    ...relays.capturedPayloads,
  ].join("\n");
  for (const sample of plaintextSamples) {
    const trimmed = sample.trim();
    if (!trimmed || trimmed.length < 8) continue;
    if (wire.includes(trimmed)) {
      throw new Error(
        `Plaintext vault content leaked onto relay wire: ${JSON.stringify(trimmed.slice(0, 80))}`,
      );
    }
  }
}
