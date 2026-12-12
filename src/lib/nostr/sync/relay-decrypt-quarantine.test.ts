import { describe, expect, test } from "bun:test";
import {
  isRelayDecryptQuarantined,
  recordRelayDecryptFailure,
  relayDecryptFingerprint,
  resetRelayDecryptQuarantineForTests,
} from "./relay-decrypt-quarantine";

describe("relay decrypt quarantine", () => {
  test("quarantines after consecutive failures under one fingerprint", () => {
    resetRelayDecryptQuarantineForTests();
    const fingerprint = relayDecryptFingerprint("aa", "vault");
    expect(recordRelayDecryptFailure("evt-1", fingerprint)).toBe(false);
    expect(recordRelayDecryptFailure("evt-1", fingerprint)).toBe(false);
    expect(recordRelayDecryptFailure("evt-1", fingerprint)).toBe(true);
    expect(isRelayDecryptQuarantined("evt-1", fingerprint)).toBe(true);
  });
});