import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { encryptNoteContent } from "@/lib/crypto/note-envelope";
import { generateVaultKeyMaterial } from "@/lib/crypto/vault-key";
import { VaultLockedError } from "@/lib/crypto/vault-session";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";

const vaultClientReadFile = mock(
  async (_mode: string, _userId: string, path: string) => ({
    path,
    content: "decrypted-markdown",
    frontmatter: { title: "", created: "", updated: "", tags: [], type: "concept" as const },
    wikilinks: [],
    wordCount: 1,
  }),
);

mock.module("./vault-client", () => ({
  vaultClientReadFile,
}));

const { createHostedVaultMarkdownSource } = await import("./vault-markdown-sources");

describe("createHostedVaultMarkdownSource encryption", () => {
  const userId = "export-user";
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vaultClientReadFile.mockClear();
    globalThis.fetch = Object.assign(
      async () => new Response(JSON.stringify({ files: ["note.md"] }), { status: 200 }),
      originalFetch,
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("readContent uses decrypted vault client path", async () => {
    const source = createHostedVaultMarkdownSource(userId);
    const content = await source.readContent("note.md");
    expect(content).toBe("decrypted-markdown");
    expect(vaultClientReadFile).toHaveBeenCalledWith("hosted", userId, "note.md");
    expect(content?.startsWith(VAULT_NOTE_ENVELOPE_PREFIX)).toBe(false);
  });

  test("locked vault fails with export/import message", async () => {
    vaultClientReadFile.mockImplementationOnce(async () => {
      throw new VaultLockedError();
    });
    const source = createHostedVaultMarkdownSource(userId);
    await expect(source.readContent("note.md")).rejects.toThrow(
      /Unlock vault encryption to export or import/,
    );
  });

  test("envelope round-trip stays plaintext in export pipeline", async () => {
    const material = generateVaultKeyMaterial();
    const envelope = await encryptNoteContent({
      vaultKey: material.vaultKey,
      keyId: material.keyId,
      userId,
      path: "note.md",
      plaintext: "# Title\n\nExported body",
    });
    expect(envelope.startsWith(VAULT_NOTE_ENVELOPE_PREFIX)).toBe(true);
    vaultClientReadFile.mockImplementationOnce(async () => ({
      path: "note.md",
      content: "# Title\n\nExported body",
      frontmatter: { title: "Title", created: "", updated: "", tags: [], type: "concept" as const },
      wikilinks: [],
      wordCount: 3,
    }));
    const source = createHostedVaultMarkdownSource(userId);
    const content = await source.readContent("note.md");
    expect(content).toBe("# Title\n\nExported body");
  });
});