import { describe, expect, test, beforeEach } from "bun:test";
import {
  bindAccountScope,
  getActiveAccountUserId,
  resetAccountScopeForTests,
} from "./account-scope";
import { setNostrSigner, getNostrSigner } from "@/lib/nostr/signer";
import { MemoryNostrSigner } from "@/lib/nostr/signers/memory-signer";
import { generateSecretKey } from "nostr-tools/pure";

describe("keyless account scope rebind (Wave 3 acceptance)", () => {
  beforeEach(async () => {
    setNostrSigner(null);
    await resetAccountScopeForTests();
  });

  test("signer owned by guest survives bindAccountScope rebind after simulated remount", async () => {
    const guestId = "local-guest:acceptance-scope";
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    expect(getActiveAccountUserId()).toBe(guestId);

    const signer = new MemoryNostrSigner(generateSecretKey());
    setNostrSigner(signer, guestId);
    expect(getNostrSigner(guestId)).not.toBeNull();

    // Simulate full document reload: clear in-memory scope, keep signer wrongly unbound
    await resetAccountScopeForTests();
    setNostrSigner(signer, null);
    expect(getNostrSigner(guestId)).toBeNull();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    setNostrSigner(signer, getActiveAccountUserId() ?? guestId);
    expect(getNostrSigner(guestId)).not.toBeNull();
  });
});
