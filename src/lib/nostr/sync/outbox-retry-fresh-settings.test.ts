import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  cancelScheduledOutboxRetry,
  resetOutboxRetryDepsForTests,
  scheduleOutboxRetryAfterBackoff,
  setOutboxRetryDepsForTests,
} from "./outbox-retry-scheduler";
import type { ClientRelaySyncContext } from "@/lib/vault/client/relay-sync-context";

describe("outbox retry fresh settings", () => {
  const userId = "retry-user";
  let storage: RevisionCapableVaultStorage;
  const flush = mock(() => Promise.resolve());

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
    flush.mockClear();
    resetOutboxRetryDepsForTests();
    setOutboxRetryDepsForTests({ flush });
    cancelScheduledOutboxRetry();
  });

  afterEach(() => {
    cancelScheduledOutboxRetry();
    resetOutboxRetryDepsForTests();
  });

  function setContext(ctx: ClientRelaySyncContext | null) {
    setOutboxRetryDepsForTests({
      flush,
      resolveContext: () => ctx,
    });
  }

  test("scheduled retry skips flush when sync is disabled at fire time", async () => {
    const signer = { getPublicKey: async () => "00" } as ClientRelaySyncContext["signer"];
    setContext({
      userId,
      signer,
      storage,
      settings: { version: 1, syncEnabled: false, relayUrls: ["ws://a"] },
    });
    scheduleOutboxRetryAfterBackoff({ userId, storage, delayMs: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(flush).toHaveBeenCalledTimes(0);
  });

  test("scheduled retry uses current relay list at fire time (removed relay not published)", async () => {
    const signer = { getPublicKey: async () => "00" } as ClientRelaySyncContext["signer"];
    setContext({
      userId,
      signer,
      storage,
      settings: { version: 1, syncEnabled: true, relayUrls: ["ws://kept-only"] },
    });
    scheduleOutboxRetryAfterBackoff({ userId, storage, delayMs: 1_000 });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(flush).toHaveBeenCalledTimes(1);
    const calls = flush.mock.calls as unknown as Array<
      [{ settings: { relayUrls: string[] } }]
    >;
    const args = calls[0]?.[0];
    if (!args) throw new Error("expected flush call");
    expect(args.settings.relayUrls).toEqual(["ws://kept-only"]);
  });
});