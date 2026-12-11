import { describe, expect, test } from "bun:test";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { deriveSyncVaultIdFromPubkey } from "./local-vault-id";

describe("deriveSyncVaultIdFromPubkey", () => {
  test("is stable for the same pubkey and differs across pubkeys", async () => {
    const a = getPublicKey(generateSecretKey());
    const b = getPublicKey(generateSecretKey());
    const idA1 = await deriveSyncVaultIdFromPubkey(a);
    const idA2 = await deriveSyncVaultIdFromPubkey(a);
    const idB = await deriveSyncVaultIdFromPubkey(b);
    expect(idA1).toBe(idA2);
    expect(idA1).not.toBe(idB);
    expect(idA1).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});