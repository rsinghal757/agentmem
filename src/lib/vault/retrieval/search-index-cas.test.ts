import { describe, expect, test } from "bun:test";
import { buildSearchDocument } from "./search-document";
import { acceptRebuildIndexWrite } from "./search-index-cas";
import { hashVaultNoteContent } from "./content-hash";
import type { VaultSearchDocument } from "./types";

const USER = "cas-user";
const UPDATED = 10_000;

function doc(
  path: string,
  content: string,
  extra: Partial<VaultSearchDocument> = {},
): VaultSearchDocument {
  const built = buildSearchDocument(USER, path, content, {
    updatedAt: UPDATED,
    embeddingsEnabled: false,
  });
  if (!built) throw new Error("bad doc");
  return { ...built, ...extra };
}

describe("acceptRebuildIndexWrite", () => {
  test("allows derived-field refresh when content hash matches at same indexVersion", () => {
    const content = "---\nupdated: x\n---\nbody";
    const hash = hashVaultNoteContent(content);
    const existing = doc("a.md", content, { indexVersion: 2, contentHash: hash });
    const incoming = buildSearchDocument(USER, "a.md", content, {
      updatedAt: UPDATED,
      embeddingsEnabled: true,
    })!;

    expect(
      acceptRebuildIndexWrite(existing, incoming, {
        contentHash: hash,
        updatedAt: UPDATED,
        indexVersion: 2,
      }),
    ).toBe(true);
  });

  test("rejects when indexed content hash is newer than rebuild snapshot", () => {
    const existing = doc("a.md", "---\n---\nnew", { indexVersion: 3 });
    const incoming = doc("a.md", "---\n---\nold", { indexVersion: 0 });

    expect(
      acceptRebuildIndexWrite(existing, incoming, {
        contentHash: hashVaultNoteContent("---\n---\nold"),
        updatedAt: UPDATED,
        indexVersion: 2,
      }),
    ).toBe(false);
  });

  test("rejects when indexVersion advanced past rebuild snapshot", () => {
    const content = "---\n---\nsame";
    const hash = hashVaultNoteContent(content);
    const existing = doc("a.md", content, { indexVersion: 4, contentHash: hash });
    const incoming = doc("a.md", content, { indexVersion: 0 });

    expect(
      acceptRebuildIndexWrite(existing, incoming, {
        contentHash: hash,
        updatedAt: UPDATED,
        indexVersion: 3,
      }),
    ).toBe(false);
  });
});