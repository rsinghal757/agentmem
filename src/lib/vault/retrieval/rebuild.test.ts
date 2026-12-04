import { describe, expect, test, beforeEach } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { buildSearchDocument } from "./search-document";
import { rebuildVaultSearchIndex } from "./rebuild";
import { hashVaultNoteContent } from "./content-hash";
import { MemoryVaultSearchIndex } from "./memory-search-index";
import { upsertSearchIndexFromRebuild } from "./search-index-upsert";
import { vaultSearch } from "@/lib/vault/search";

const USER = "rebuild-safety-user";
const STABLE_UPDATED = "2024-06-15T12:00:00.000Z";
const STABLE_UPDATED_MS = Date.parse(STABLE_UPDATED);

function noteWithUpdated(body: string, updated: string = STABLE_UPDATED): string {
  return `---
title: "Note"
created: "2024-01-01T00:00:00.000Z"
updated: "${updated}"
tags: []
type: reference
---

${body}`;
}

describe("rebuildVaultSearchIndex", () => {
  let storage: InMemoryVaultStorage;

  beforeEach(() => {
    storage = new InMemoryVaultStorage();
  });

  test("preserves storage modification timestamps instead of using Date.now()", async () => {
    const content = noteWithUpdated("Timestamped body");
    await storage.write(USER, "time.md", content);
    const index = storage.getSearchIndex();
    await index.clearSearchIndexBackfillComplete(USER);

    const writtenRow = (await storage.listWithUpdatedAt(USER)).find((row) => row.path === "time.md");
    expect(writtenRow).toBeDefined();
    const writtenAt = writtenRow!.updatedAt;
    expect(writtenAt).toBeGreaterThan(0);

    const rebuildStarted = Date.now();
    await rebuildVaultSearchIndex(USER, storage, index);

    const doc = await index.getDocument(USER, "time.md");
    expect(doc).not.toBeNull();
    expect(doc!.updatedAt).toBe(writtenAt);
    expect(doc!.updatedAt).toBeLessThanOrEqual(rebuildStarted);
  });

  test("does not overwrite a newer incremental index row during rebuild", async () => {
    const oldContent = noteWithUpdated("StaleOldToken body");
    const newContent = noteWithUpdated("FreshNewToken body", "2025-01-02T00:00:00.000Z");

    await storage.write(USER, "race.md", oldContent);
    const index = storage.getSearchIndex();

    await storage.write(USER, "race.md", newContent);
    const newer = await index.getDocument(USER, "race.md");
    expect(newer?.corpus).toContain("freshnewtoken");

    const staleDoc = buildSearchDocument(USER, "race.md", oldContent, {
      updatedAt: STABLE_UPDATED_MS,
    });
    expect(staleDoc).not.toBeNull();

    const outcome = await upsertSearchIndexFromRebuild(index, storage, staleDoc!, {
      content: oldContent,
      updatedAt: STABLE_UPDATED_MS,
    });
    expect(outcome).toBe("skipped");

    const after = await index.getDocument(USER, "race.md");
    expect(after?.corpus).toContain("freshnewtoken");
    expect(after?.corpus).not.toContain("staleoldtoken");
  });

  test("drops index rows when a note is deleted during rebuild", async () => {
    const content = noteWithUpdated("DeleteMeToken");
    await storage.write(USER, "gone.md", content);
    const index = storage.getSearchIndex();

    const staleDoc = buildSearchDocument(USER, "gone.md", content, {
      updatedAt: STABLE_UPDATED_MS,
    });
    await storage.delete(USER, "gone.md");

    const outcome = await upsertSearchIndexFromRebuild(index, storage, staleDoc!, {
      content,
      updatedAt: STABLE_UPDATED_MS,
    });
    expect(outcome).toBe("removed");
    expect(await index.getDocument(USER, "gone.md")).toBeNull();
  });

  test("atomic rebuild upsert loses when incremental edit bumps index version at same updatedAt", async () => {
    const index = new MemoryVaultSearchIndex();
    const path = "tie.md";
    const contentA = noteWithUpdated("AlphaToken");
    const contentB = noteWithUpdated("BetaToken same timestamp");
    const updatedAt = STABLE_UPDATED_MS;

    const docA = buildSearchDocument(USER, path, contentA, { updatedAt });
    const docB = buildSearchDocument(USER, path, contentB, { updatedAt });
    expect(docA).not.toBeNull();
    expect(docB).not.toBeNull();

    await index.compareAndSetIncremental(docA!);
    await index.compareAndSetIncremental(docB!);

    const staleA = buildSearchDocument(USER, path, contentA, { updatedAt });
    const outcome = await index.compareAndSetFromRebuild(
      { ...staleA!, indexVersion: 0 },
      {
        content: contentA,
        contentHash: hashVaultNoteContent(contentA),
        updatedAt,
        indexVersion: 1,
      },
    );
    expect(outcome).toBe("skipped");

    const finalDoc = await index.getDocument(USER, path);
    expect(finalDoc?.corpus).toContain("betatoken");
    expect(finalDoc?.corpus).not.toContain("alphatoken");
    expect(finalDoc!.indexVersion).toBeGreaterThan(0);
  });

  test("indexes empty markdown notes and completes backfill", async () => {
    await storage.write(USER, "empty.md", "");
    const index = storage.getSearchIndex();
    await index.clearSearchIndexBackfillComplete(USER);

    await rebuildVaultSearchIndex(USER, storage, index);

    expect(await index.isSearchIndexBackfillComplete(USER)).toBe(true);
    const doc = await index.getDocument(USER, "empty.md");
    expect(doc).not.toBeNull();
    expect(doc!.contentHash).toBe(hashVaultNoteContent(""));
    expect(doc!.corpus.length).toBeGreaterThanOrEqual(0);
  });

  test("rebuild refreshes embeddings when note content is unchanged", async () => {
    const index = new MemoryVaultSearchIndex();
    const path = "embed.md";
    const content = noteWithUpdated("EmbeddingRefreshToken");
    const updatedAt = STABLE_UPDATED_MS;

    const withoutEmbedding = buildSearchDocument(USER, path, content, {
      updatedAt,
      embeddingsEnabled: false,
    });
    expect(withoutEmbedding).not.toBeNull();
    await index.compareAndSetIncremental(withoutEmbedding!);
    expect((await index.getDocument(USER, path))?.embedding).toBeUndefined();

    const withEmbedding = buildSearchDocument(USER, path, content, {
      updatedAt,
      embeddingsEnabled: true,
    });
    const outcome = await index.compareAndSetFromRebuild(withEmbedding!, {
      content,
      contentHash: hashVaultNoteContent(content),
      updatedAt,
      indexVersion: 1,
    });
    expect(outcome).toBe("written");
    const stored = await index.getDocument(USER, path);
    expect(stored?.embedding).toBeDefined();
    expect(stored?.corpus).toContain("embeddingrefreshtoken");
    expect(stored?.indexVersion).toBe(1);
  });

  test("upsertSearchIndexFromRebuild skips when storage changes immediately before CAS", async () => {
    const contentA = noteWithUpdated("BeforeCasToken");
    const contentB = noteWithUpdated("AfterCasToken", "2025-04-01T00:00:00.000Z");
    await storage.write(USER, "cas.md", contentA);
    const index = storage.getSearchIndex();

    const staleDoc = buildSearchDocument(USER, "cas.md", contentA, {
      updatedAt: STABLE_UPDATED_MS,
    });
    expect(staleDoc).not.toBeNull();

    await storage.write(USER, "cas.md", contentB);

    const outcome = await upsertSearchIndexFromRebuild(index, storage, staleDoc!, {
      content: contentA,
      updatedAt: STABLE_UPDATED_MS,
    });
    expect(outcome).toBe("skipped");

    const doc = await index.getDocument(USER, "cas.md");
    expect(doc?.corpus).toContain("aftercastoken");
  });

  test("end-to-end search keeps concurrent edits during rebuild", async () => {
    await storage.write(USER, "live.md", noteWithUpdated("AlphaToken"));
    const index = storage.getSearchIndex();
    await index.clearSearchIndexBackfillComplete(USER);

    const rebuildPromise = rebuildVaultSearchIndex(USER, storage, index);
    await storage.write(USER, "live.md", noteWithUpdated("BetaToken concurrent", "2025-03-01T00:00:00.000Z"));
    await rebuildPromise;

    const results = await vaultSearch(USER, "BetaToken", "fulltext", 5, storage);
    expect(results[0]?.path).toBe("live.md");
    expect(results[0]?.snippet).toContain("BetaToken");
  });
});