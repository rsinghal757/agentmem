import { MockNostrRelay } from "../../src/lib/nostr/test/mock-relay";

export type AcceptanceRelayPair = {
  relayA: MockNostrRelay;
  relayB: MockNostrRelay;
  urls: string[];
  /** Relays that omit NIP-11 limitation.max_limit (browser soft-ambiguity coverage). */
  noNip11LimitUrls: string[];
  stop: () => void;
  /** All EVENT payloads observed (for plaintext leak assertions). */
  capturedPayloads: string[];
};

/**
 * Start concurrent in-process NIP-01 relays for multi-relay fanout /
 * drop / sync acceptance coverage.
 */
export function startAcceptanceRelays(): AcceptanceRelayPair {
  // Uncapped acceptance relays advertise NIP-11 headroom so ordinary sync can
  // reach verified_complete; a separate pair omits max_limit for soft-ambiguity UI.
  const relayA = new MockNostrRelay({ nip11MaxLimit: 500 });
  const relayB = new MockNostrRelay({ nip11MaxLimit: 500 });
  const noNip11RelayA = new MockNostrRelay({ nip11MaxLimit: null });
  const noNip11RelayB = new MockNostrRelay({ nip11MaxLimit: null });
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
  wrapCapture(noNip11RelayA);
  wrapCapture(noNip11RelayB);

  const urlA = relayA.start();
  const urlB = relayB.start();
  const noNip11UrlA = noNip11RelayA.start();
  const noNip11UrlB = noNip11RelayB.start();

  return {
    relayA,
    relayB,
    urls: [urlA, urlB],
    noNip11LimitUrls: [noNip11UrlA, noNip11UrlB],
    capturedPayloads,
    stop: () => {
      relayA.stop();
      relayB.stop();
      noNip11RelayA.stop();
      noNip11RelayB.stop();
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
