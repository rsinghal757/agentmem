import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { capturedStoredKeyConfirmationInvalid } from "./local-key-confirmation";

describe("capturedStoredKeyConfirmationInvalid", () => {
  test("is false when no confirmation was captured", () => {
    const stored = getPublicKey(generateSecretKey());
    expect(capturedStoredKeyConfirmationInvalid(null, stored)).toBe(false);
    expect(capturedStoredKeyConfirmationInvalid(null, null)).toBe(false);
  });

  test("is true when storage key was removed", () => {
    const captured = getPublicKey(generateSecretKey());
    expect(capturedStoredKeyConfirmationInvalid(captured, null)).toBe(true);
  });

  test("is true when storage pubkey differs from captured", () => {
    const captured = getPublicKey(generateSecretKey());
    const other = getPublicKey(generateSecretKey());
    expect(capturedStoredKeyConfirmationInvalid(captured, other)).toBe(true);
  });

  test("is false when storage still matches captured", () => {
    const secret = generateSecretKey();
    const captured = getPublicKey(secret);
    expect(capturedStoredKeyConfirmationInvalid(captured, captured)).toBe(false);
    expect(capturedStoredKeyConfirmationInvalid(captured, getPublicKey(secret))).toBe(false);
  });
});