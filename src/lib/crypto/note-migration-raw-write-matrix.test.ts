import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";

describe("raw vault blob CAS matrix", () => {
  const userId = "cas-matrix";

  test.each([
    {
      label: "compareAndSetNoteContent writes when snapshot matches",
      run: async (inner: IndexedDbVaultStorage) => {
        await inner.write(userId, "a.md", "v1");
        const outcome = await inner.compareAndSetNoteContent(userId, "a.md", "v1", "v2");
        expect(outcome).toBe("written");
        expect(await inner.read(userId, "a.md")).toBe("v2");
      },
    },
    {
      label: "compareAndSetNoteContent conflicts on concurrent edit",
      run: async (inner: IndexedDbVaultStorage) => {
        await inner.write(userId, "b.md", "v1");
        await inner.patchNoteContentAtPath(userId, "b.md", "v2-user");
        const outcome = await inner.compareAndSetNoteContent(userId, "b.md", "v1", "v-migrate");
        expect(outcome).toBe("conflict");
        expect(await inner.read(userId, "b.md")).toBe("v2-user");
      },
    },
    {
      label: "compareAndSetNoteContent does not resurrect deleted notes",
      run: async (inner: IndexedDbVaultStorage) => {
        await inner.write(userId, "c.md", "v1");
        await inner.delete(userId, "c.md");
        const outcome = await inner.compareAndSetNoteContent(userId, "c.md", "v1", "v-migrate");
        expect(outcome === "deleted" || outcome === "missing").toBe(true);
        expect(await inner.exists(userId, "c.md")).toBe(false);
      },
    },
  ])("$label", async ({ run }) => {
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    await run(inner);
  });
});