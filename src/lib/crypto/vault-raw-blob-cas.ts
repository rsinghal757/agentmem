import type { VaultStorage } from "@/types/vault";

function getUnderlyingVaultStorage(storage: VaultStorage): VaultStorage {
  const withUnderlying = storage as VaultStorage & {
    getUnderlyingStorage?: () => VaultStorage;
  };
  return withUnderlying.getUnderlyingStorage?.() ?? storage;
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

type CasCapableStorage = VaultStorage & {
  patchNoteContentAtPath?: (userId: string, path: string, content: string) => Promise<void>;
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
    await inner.patchNoteContentAtPath(userId, path, nextBlob);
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
    patchRevisionMarkdown?: (userId: string, revisionId: string, markdown: string) => Promise<void>;
  };
  const rev = inner as RevisionReader;
  if (typeof rev.getRevision !== "function") {
    return "missing";
  }
  const row = await rev.getRevision(userId, revisionId);
  if (!row?.markdown) {
    return "missing";
  }
  if (row.markdown !== expectedMarkdown) {
    return "conflict";
  }
  if (typeof rev.patchRevisionMarkdown !== "function") {
    return "conflict";
  }
  await rev.patchRevisionMarkdown(userId, revisionId, nextMarkdown);
  return "written";
}