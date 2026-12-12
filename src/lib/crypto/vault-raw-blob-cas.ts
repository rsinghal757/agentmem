import type { VaultStorage } from "@/types/vault";
import { unwrapVaultStorageChain } from "@/lib/vault/vault-storage-unwrap";

function getUnderlyingVaultStorage(storage: VaultStorage): VaultStorage {
  return unwrapVaultStorageChain(storage);
}

async function readRawHeadBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
): Promise<string | null> {
  const underlying = getUnderlyingVaultStorage(storage);
  const inner = underlying as VaultStorage & {
    readCiphertext?: (uid: string, p: string) => Promise<string | null>;
  };
  if (typeof inner.readCiphertext === "function") {
    return inner.readCiphertext(userId, path);
  }
  return underlying.read(userId, path);
}

export type VaultRawBlobCasOutcome = "written" | "conflict" | "deleted" | "missing";

export type VaultDualBlobCasOutcome =
  | { status: "written" }
  | { status: "conflict"; note?: VaultRawBlobCasOutcome; revision?: VaultRawBlobCasOutcome }
  | { status: "missing" }
  | { status: "deleted" };

type CasCapableStorage = VaultStorage & {
  patchNoteContentAtPath?: (
    userId: string,
    path: string,
    content: string,
  ) => Promise<void | "written" | "missing">;
  compareAndSetNoteContent?: (
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ) => Promise<VaultRawBlobCasOutcome>;
  compareAndSetRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ) => Promise<VaultRawBlobCasOutcome>;
  compareAndSetNoteAndRevision?: (
    userId: string,
    path: string,
    revisionId: string,
    expectedContent: string,
    nextContent: string,
  ) => Promise<VaultDualBlobCasOutcome>;
};

function casCapable(storage: VaultStorage): CasCapableStorage {
  return getUnderlyingVaultStorage(storage) as CasCapableStorage;
}

/** Head note blob CAS — never creates a note or resurrects a deletion. */
export async function compareAndSetRawVaultBlob(
  storage: VaultStorage,
  userId: string,
  path: string,
  expectedBlob: string,
  nextBlob: string,
): Promise<VaultRawBlobCasOutcome> {
  const inner = casCapable(storage);
  if (typeof inner.compareAndSetNoteContent === "function") {
    return inner.compareAndSetNoteContent(userId, path, expectedBlob, nextBlob);
  }
  const current = await readRawHeadBlob(storage, userId, path);
  if (current === null) {
    return "missing";
  }
  const exists = await inner.exists(userId, path);
  if (!exists) {
    return "deleted";
  }
  if (current !== expectedBlob) {
    return "conflict";
  }
  if (typeof inner.patchNoteContentAtPath === "function") {
    const patched = await inner.patchNoteContentAtPath(userId, path, nextBlob);
    if (patched === "missing") {
      return "missing";
    }
    return "written";
  }
  return "conflict";
}

export async function compareAndSetRawRevisionMarkdown(
  storage: VaultStorage,
  userId: string,
  revisionId: string,
  expectedMarkdown: string,
  nextMarkdown: string,
): Promise<VaultRawBlobCasOutcome> {
  const inner = casCapable(storage);
  if (typeof inner.compareAndSetRevisionMarkdown === "function") {
    return inner.compareAndSetRevisionMarkdown(
      userId,
      revisionId,
      expectedMarkdown,
      nextMarkdown,
    );
  }
  type RevisionReader = {
    getRevision?: (userId: string, revisionId: string) => Promise<{ markdown: string } | null>;
    patchRevisionMarkdown?: (
      userId: string,
      revisionId: string,
      markdown: string,
    ) => Promise<"written" | "missing">;
  };
  const rev = inner as RevisionReader;
  if (typeof rev.getRevision !== "function") {
    return "missing";
  }
  const row = await rev.getRevision(userId, revisionId);
  if (row == null) {
    return "missing";
  }
  if (row.markdown !== expectedMarkdown) {
    return "conflict";
  }
  if (typeof rev.patchRevisionMarkdown !== "function") {
    return "conflict";
  }
  const patched = await rev.patchRevisionMarkdown(userId, revisionId, nextMarkdown);
  if (patched === "missing") {
    return "missing";
  }
  return "written";
}

/**
 * Atomic note-head + revision reseal. Prefer a single storage transaction when
 * available; otherwise run both CAS ops and surface conflict if either fails.
 */
export async function compareAndSetRawNoteAndRevision(
  storage: VaultStorage,
  userId: string,
  path: string,
  revisionId: string,
  expectedBlob: string,
  nextBlob: string,
): Promise<VaultDualBlobCasOutcome> {
  const inner = casCapable(storage);
  if (typeof inner.compareAndSetNoteAndRevision === "function") {
    return inner.compareAndSetNoteAndRevision(
      userId,
      path,
      revisionId,
      expectedBlob,
      nextBlob,
    );
  }

  const revisionOutcome = await compareAndSetRawRevisionMarkdown(
    storage,
    userId,
    revisionId,
    expectedBlob,
    nextBlob,
  );
  if (revisionOutcome !== "written") {
    return {
      status: revisionOutcome === "missing" ? "missing" : "conflict",
      revision: revisionOutcome,
    };
  }
  const noteOutcome = await compareAndSetRawVaultBlob(
    storage,
    userId,
    path,
    expectedBlob,
    nextBlob,
  );
  if (noteOutcome !== "written") {
    return {
      status: noteOutcome === "missing" || noteOutcome === "deleted" ? noteOutcome : "conflict",
      note: noteOutcome,
      revision: "written",
    };
  }
  return { status: "written" };
}