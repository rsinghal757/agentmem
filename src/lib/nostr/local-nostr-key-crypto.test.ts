import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import {
  isIdbWriteTransactionActiveForTests,
  setThrowIfAsyncWorkDuringIdbWriteForTests,
  wrapNostrSecretForStorage,
  unwrapNostrSecretFromStorage,
} from "./local-nostr-key-crypto";

describe("local nostr device key IDB", () => {
  beforeEach(() => {
    setThrowIfAsyncWorkDuringIdbWriteForTests(false);
    Object.defineProperty(globalThis, "indexedDB", {
      value: indexedDB,
      configurable: true,
    });
  });

  test("creates device key without async work inside IDB write transaction", async () => {
    setThrowIfAsyncWorkDuringIdbWriteForTests(true);
    const tag = {};
    const secret = generateSecretKey();
    const pubkeyHex = getPublicKey(secret);
    const wrapped = await wrapNostrSecretForStorage({
      driverTag: tag,
      secretKey: secret,
      pubkeyHex,
    });
    expect(isIdbWriteTransactionActiveForTests()).toBe(false);
    const roundTrip = await unwrapNostrSecretFromStorage({
      driverTag: tag,
      pubkeyHex,
      ivB64: wrapped.ivB64,
      ctB64: wrapped.ctB64,
      mode: "device",
    });
    expect(roundTrip).toEqual(secret);
  });

  test("concurrent wraps share one device key", async () => {
    const tag = {};
    const a = generateSecretKey();
    const b = generateSecretKey();
    const [wa, wb] = await Promise.all([
      wrapNostrSecretForStorage({
        driverTag: tag,
        secretKey: a,
        pubkeyHex: getPublicKey(a),
      }),
      wrapNostrSecretForStorage({
        driverTag: tag,
        secretKey: b,
        pubkeyHex: getPublicKey(b),
      }),
    ]);
    expect(wa.mode).toBe("device");
    expect(wb.mode).toBe("device");
  });
});