import type { NoteHead } from "@/types/vault";

export type MoveNoteCasFailure = "source_conflict" | "missing_source" | "target_exists";

export type MoveNoteCasResult =
  | { ok: true; head: NoteHead }
  | { ok: false; reason: MoveNoteCasFailure };

export type RestoreSnapshotCasFailure = "target_mismatch";

export type RestoreSnapshotCasResult =
  | { ok: true; head: NoteHead }
  | { ok: false; reason: RestoreSnapshotCasFailure; actualTargetPath: string };

export type EncryptedMoveCommit = {
  expectedSourceContent: string;
  noteContent: string;
  revisionMarkdown: string;
};

export type EncryptedRestoreCommit = {
  expectedTargetPath: string;
  aadPath: string;
  noteContent: string;
  revisionMarkdown: string;
};

export type MergeRevisionCommit = {
  noteId: string;
  path: string;
  parentRevisionIds: string[];
  noteContent: string;
  revisionMarkdown: string;
  meta?: Record<string, unknown>;
};

export const ENCRYPTED_REVISION_CAS_MAX_ATTEMPTS = 8;

export type RevisionCasCapableStorage = {
  moveNoteCas?: (
    userId: string,
    fromPath: string,
    toPath: string,
    commit: EncryptedMoveCommit,
  ) => Promise<MoveNoteCasResult>;
  restoreRevisionSnapshotCas?: (
    userId: string,
    revision: import("@/types/vault").NoteRevision,
    revisionId: string,
    commit: EncryptedRestoreCommit,
  ) => Promise<RestoreSnapshotCasResult>;
};