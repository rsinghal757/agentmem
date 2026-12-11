import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mutate } from "swr";
import { cache, serialize } from "swr/_internal";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import { ingestRevisionBatch } from "@/lib/nostr/sync/inbox-batch";
import {
  revalidateVaultCachesForPaths,
  vaultFileSwrKey,
} from "./revalidate-vault-swr";
import { vaultCacheValueContainsPlaintext } from "./purge-vault-caches";

describe("relay sync ingest SWR revalidation", () => {
  const vaultCacheKey = "local:swr-test:lk0";

  beforeEach(() => {
    void mutate(() => true, undefined, { revalidate: false });
  });

  afterEach(() => {
    void mutate(() => true, undefined, { revalidate: false });
  });

  test("agent-style revalidation refreshes file key after ingest applies head", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "u";
    await storage.write(userId, "remote.md", "local");
    const head = await storage.getNoteHead(userId, "remote.md");

    const remoteUpdate = createNoteRevision({
      noteId: head!.noteId,
      revisionId: "rev-remote",
      path: "remote.md",
      markdown: "from-relay",
      operation: "update",
      parentRevisionIds: [head!.currentRevisionId!],
      timestamp: Date.now() + 1,
    });

    const fileKey = vaultFileSwrKey(vaultCacheKey, "remote.md");
    await mutate(fileKey, { content: "stale-ui" }, { revalidate: false });
    expect(
      vaultCacheValueContainsPlaintext(await mutate(fileKey), "stale-ui"),
    ).toBe(true);

    const batch = await ingestRevisionBatch(storage, userId, [remoteUpdate]);
    expect(batch.appliedPaths).toContain("remote.md");
    await revalidateVaultCachesForPaths(vaultCacheKey, batch.appliedPaths);

    const [serialized] = serialize(fileKey);
    const entry = cache.get(serialized);
    expect(entry?.data).toBeUndefined();
  });
});