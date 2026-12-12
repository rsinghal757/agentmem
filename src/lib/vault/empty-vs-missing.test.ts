/**
 * Wave 2 / P1-5 regression: empty note content ("") must never be treated as missing.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "@/lib/crypto/note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  countUnencryptedAtRest,
  encryptExistingPlaintextAtRest,
  readRawVaultBlob,
} from "@/lib/crypto/note-migration";
import { compareAndSetRawRevisionMarkdown } from "@/lib/crypto/vault-raw-blob-cas";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { generateVaultKeyMaterial } from "@/lib/crypto/vault-key";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { vaultClientReadFile } from "@/lib/vault/client/vault-client";
import { VaultFileNotFoundError } from "@/lib/vault/errors";
import { isVaultNoteContentMissing } from "@/lib/vault/retrieval/vault-note-content";
import { isHostedNoteRowSealed } from "@/lib/vault/hosted-seal-state";
import {
  executeVaultLink,
  executeVaultRead,
  executeVaultWrite,
} from "@/lib/vault/vault-tool-executors";

function lsDriver() {
  const driver = new Map<string, string>();
  return {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
}

/** Mirrors NoteDocument missing-state gate after empty-vs-missing fix. */
function isNoteDocumentMissing(
  error: unknown,
  content: string | undefined,
): boolean {
  return Boolean(error) || content === undefined;
}

describe("empty vs missing — storage contract", () => {
  test("isVaultNoteContentMissing treats only null as missing", () => {
    expect(isVaultNoteContentMissing(null)).toBe(true);
    expect(isVaultNoteContentMissing("")).toBe(false);
    expect(isVaultNoteContentMissing("x")).toBe(false);
  });

  test("memory storage round-trips empty notes and distinguishes delete", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "empty-mem";
    await storage.write(userId, "empty.md", "");
    expect(await storage.read(userId, "empty.md")).toBe("");
    expect(await storage.exists(userId, "empty.md")).toBe(true);
    expect(await storage.read(userId, "missing.md")).toBeNull();
    await storage.delete(userId, "empty.md");
    expect(await storage.read(userId, "empty.md")).toBeNull();
  });

  test("indexeddb storage round-trips empty notes", async () => {
    const storage = createTestIndexedDbVaultStorage(indexedDB);
    const userId = "empty-idb";
    await storage.clear();
    await storage.write(userId, "empty.md", "");
    expect(await storage.read(userId, "empty.md")).toBe("");
    expect(await storage.exists(userId, "empty.md")).toBe(true);
  });
});

describe("empty vs missing — agent tools", () => {
  const userId = "empty-tools";

  test("vault_read reports found for empty notes", async () => {
    const storage = new InMemoryVaultStorage();
    await executeVaultWrite(userId, storage, {
      path: "blank.md",
      content: "",
      reason: "create empty",
    });
    const result = await executeVaultRead(userId, storage, "blank.md");
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.content).toBe("");
    }
    const missing = await executeVaultRead(userId, storage, "gone.md");
    expect(missing.found).toBe(false);
  });

  test("vault_link can append from an empty source note", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "from.md", "");
    await storage.write(userId, "to.md", "# Target\n");
    const fromHead = await storage.getNoteHead(userId, "from.md");
    const link = await executeVaultLink(userId, storage, {
      fromPath: "from.md",
      toPath: "to.md",
      context: "link",
      expectedRevisionId: fromHead?.currentRevisionId ?? null,
    });
    expect(link.success).toBe(true);
    const read = await executeVaultRead(userId, storage, "from.md");
    expect(read.found).toBe(true);
    if (read.found) {
      expect(read.content).toContain("[[to]]");
    }
  });
});

describe("empty vs missing — local vault client", () => {
  const userId = "empty-client";

  beforeEach(() => {
    setClientVaultStorage(null);
  });

  test("vaultClientReadFile returns empty string for empty local notes", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "empty.md", "");
    setClientVaultStorage(storage);
    const file = await vaultClientReadFile("local", userId, "empty.md");
    expect(file.content).toBe("");
  });

  test("vaultClientReadFile rejects missing notes without treating empty as missing", async () => {
    const storage = new InMemoryVaultStorage();
    await storage.write(userId, "empty.md", "");
    setClientVaultStorage(storage);
    const empty = await vaultClientReadFile("local", userId, "empty.md");
    expect(empty.content).toBe("");
    await expect(vaultClientReadFile("local", userId, "missing.md")).rejects.toBeInstanceOf(
      VaultFileNotFoundError,
    );
  });
});

describe("empty vs missing — encryption round-trip and move", () => {
  const userId = "empty-crypto";

  test("encryptNoteContent / decryptNoteContent round-trip empty plaintext", async () => {
    const material = generateVaultKeyMaterial();
    for (const versionArgs of [
      {},
      { noteId: "n1", revisionId: "r1" },
    ] as const) {
      const envelope = await encryptNoteContent({
        vaultKey: material.vaultKey,
        keyId: material.keyId,
        userId,
        path: "empty.md",
        plaintext: "",
        ...versionArgs,
      });
      expect(isEncryptedNoteEnvelope(envelope)).toBe(true);
      const decoded = await decryptNoteContent({
        vaultKey: material.vaultKey,
        userId,
        path: "empty.md",
        envelope,
        ...versionArgs,
      });
      expect(decoded).toBe("");
    }
  });

  test("EncryptedVaultStorage write/read preserves empty notes under encryption", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await storage.write(userId, "empty.md", "");
    expect(await storage.read(userId, "empty.md")).toBe("");
    const raw = await inner.read(userId, "empty.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
  });

  test("EncryptedVaultStorage can move a legacy empty plaintext note", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    // Write while encryption is off so the blob is legacy plaintext "".
    await inner.write(userId, "legacy-empty.md", "");
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await storage.moveNote(userId, "legacy-empty.md", "moved-empty.md");
    expect(await storage.read(userId, "moved-empty.md")).toBe("");
    expect(await storage.read(userId, "legacy-empty.md")).toBeNull();
  });
});

describe("empty vs missing — sealing / migration", () => {
  const userId = "empty-seal";

  test("countUnencryptedAtRest counts empty plaintext heads and revisions", async () => {
    const inner = new InMemoryVaultStorage();
    await inner.write(userId, "empty.md", "");
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    // Encryption is on, but existing empty head is still plaintext at rest.
    const counts = await countUnencryptedAtRest(storage, userId);
    expect(counts.heads).toBeGreaterThanOrEqual(1);
    expect(counts.total).toBeGreaterThanOrEqual(1);
  });

  test("encryptExistingPlaintextAtRest seals empty plaintext notes", async () => {
    const inner = new InMemoryVaultStorage();
    await inner.write(userId, "empty.md", "");
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    const unlocked = session.requireUnlocked();
    const result = await encryptExistingPlaintextAtRest({
      storage,
      userId,
      session: unlocked,
    });
    expect(result.errors).toBe(0);
    expect(result.encrypted).toBeGreaterThan(0);
    const raw = await readRawVaultBlob(storage, userId, "empty.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(await storage.read(userId, "empty.md")).toBe("");
    expect((await countUnencryptedAtRest(storage, userId)).total).toBe(0);
  });

  test("isHostedNoteRowSealed treats empty plaintext as unsealed", () => {
    expect(
      isHostedNoteRowSealed({
        content: "",
        title: null,
        tags: null,
        searchBody: null,
        embeddingJson: null,
      }),
    ).toBe(false);
  });

  test("memory purge deletes empty plaintext historical revisions once heads are sealed", async () => {
    const memory = new InMemoryVaultStorage();
    await memory.write(userId, "n.md", "plain");
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    const storage = new EncryptedVaultStorage(memory, buildVaultCryptoAccess(session));
    const unlocked = session.requireUnlocked();
    await encryptExistingPlaintextAtRest({ storage, userId, session: unlocked });

    const firstHead = await memory.getNoteHead(userId, "n.md");
    await storage.write(userId, "n.md", "next");
    const afterWrite = await memory.getNoteHead(userId, "n.md");
    const superseded = firstHead!.currentRevisionId!;
    expect(superseded).not.toBe(afterWrite!.currentRevisionId);

    // Leave a superseded revision as empty plaintext (intentionally not sealed).
    await memory.patchRevisionMarkdown(userId, superseded, "");

    const purged = await memory.purgePlaintextRevisionsForUser(userId);
    expect(purged).toBeGreaterThanOrEqual(1);
    expect(await memory.getRevision(userId, superseded)).toBeNull();
  });
});

describe("empty vs missing — revision CAS fallback", () => {
  test("compareAndSetRawRevisionMarkdown accepts empty expected markdown", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "empty-cas";
    // Storage without compareAndSetRevisionMarkdown forces the fallback path.
    const bare = {
      async getRevision(_userId: string, revisionId: string) {
        if (revisionId === "rev-empty") {
          return { markdown: "" };
        }
        return null;
      },
      async patchRevisionMarkdown() {
        /* no-op */
      },
    };
    const outcome = await compareAndSetRawRevisionMarkdown(
      bare as never,
      userId,
      "rev-empty",
      "",
      "0xmem:enc:v1:sealed",
    );
    expect(outcome).toBe("written");
  });
});

describe("empty vs missing — UI gates", () => {
  test("NoteDocument missing gate allows empty content", () => {
    expect(isNoteDocumentMissing(undefined, "")).toBe(false);
    expect(isNoteDocumentMissing(undefined, undefined)).toBe(true);
    expect(isNoteDocumentMissing(new Error("File not found"), undefined)).toBe(true);
  });

  test("VaultFileNotFoundError is distinct from generic errors", () => {
    const missing = new VaultFileNotFoundError("empty.md");
    expect(missing).toBeInstanceOf(VaultFileNotFoundError);
    expect(missing.message).toBe("File not found");
    expect(new Error("File not found")).not.toBeInstanceOf(VaultFileNotFoundError);
  });
});
