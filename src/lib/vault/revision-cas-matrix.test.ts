import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";

type CasVault = IndexedDbVaultStorage | InMemoryVaultStorage;

describe("revision move/restore CAS matrix", () => {
  const userId = "revision-cas-matrix";

  test.each([
    {
      label: "IndexedDB moveNoteCas rejects stale source snapshot",
      factory: () => createTestIndexedDbVaultStorage(indexedDB),
    },
    {
      label: "InMemory moveNoteCas rejects stale source snapshot",
      factory: () => new InMemoryVaultStorage(),
    },
  ])("$label", async ({ factory }) => {
    const inner = factory() as CasVault;
    await inner.clear();
    await inner.write(userId, "from.md", "v1");
    await inner.write(userId, "from.md", "v2-user");
    const result = await inner.moveNoteCas(userId, "from.md", "to.md", {
      expectedSourceContent: "v1",
      noteContent: "v-migrate",
      revisionMarkdown: "v-migrate",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("source_conflict");
    }
    expect(await inner.read(userId, "from.md")).toBe("v2-user");
    expect(await inner.exists(userId, "to.md")).toBe(false);
  });

  test.each([
    {
      label: "IndexedDB restoreRevisionSnapshotCas rejects destination drift",
      factory: () => createTestIndexedDbVaultStorage(indexedDB),
    },
    {
      label: "InMemory restoreRevisionSnapshotCas rejects destination drift",
      factory: () => new InMemoryVaultStorage(),
    },
  ])("$label", async ({ factory }) => {
    const inner = factory() as CasVault;
    await inner.clear();
    await inner.write(userId, "note.md", "body-a");
    await inner.write(userId, "note.md", "body-b");
    const head = await inner.getNoteHead(userId, "note.md");
    const revisions = await inner.listRevisions(userId, head!.noteId);
    const target = revisions.find((r) => r.markdown === "body-a")!;

    const preview =
      typeof inner.previewRestoreTargetPath === "function"
        ? await inner.previewRestoreTargetPath(userId, target)
        : "note.md";

    const result = await inner.restoreRevisionSnapshotCas!(
      userId,
      target,
      target.revisionId,
      {
        expectedTargetPath: preview,
        aadPath: "wrong-aad-path.md",
        noteContent: "sealed",
        revisionMarkdown: "sealed",
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("target_mismatch");
    }
    expect(await inner.read(userId, "note.md")).toBe("body-b");
  });
});