import {
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "./note-envelope";
import { VaultLockedError, type UnlockedVaultSession } from "./vault-session";
import {
  compareAndSetRawNoteAndRevision,
  type VaultDualBlobCasOutcome,
} from "./vault-raw-blob-cas";
import { normalizeVaultPath } from "@/lib/vault/paths";
import type { RevisionCapableVaultStorage } from "@/types/vault";

export class HostedV2ResealConflictError extends Error {
  readonly outcome: VaultDualBlobCasOutcome;

  constructor(outcome: VaultDualBlobCasOutcome) {
    super("hosted_v2_reseal_conflict");
    this.name = "HostedV2ResealConflictError";
    this.outcome = outcome;
  }
}

export function assertHostedPutCiphertext(params: {
  encryptionRequired: boolean;
  content: string;
}): void {
  if (!params.encryptionRequired) return;
  if (!isEncryptedNoteEnvelope(params.content)) {
    throw new Error("hosted_plaintext_rejected");
  }
}

export async function encryptHostedVaultBody(params: {
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
  noteId?: string;
  revisionId?: string;
}): Promise<string> {
  return encryptNoteContent({
    vaultKey: params.session.vaultKey,
    keyId: params.session.keyId,
    userId: params.userId,
    path: params.path,
    plaintext: params.plaintext,
    ...(params.noteId ? { noteId: params.noteId } : {}),
    ...(params.revisionId ? { revisionId: params.revisionId } : {}),
  });
}

/**
 * Hosted/local-backend encrypted write that never leaves a v1 head behind:
 * placeholder seal → commit → CAS reseal to v2 bound to note/revision ids.
 */
export async function writeHostedEncryptedNote(params: {
  storage: RevisionCapableVaultStorage;
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
}): Promise<{ noteId: string; revisionId: string; envelope: string }> {
  const path = normalizeVaultPath(params.path);
  const placeholder = await encryptHostedVaultBody({
    session: params.session,
    userId: params.userId,
    path,
    plaintext: params.plaintext,
  });
  await params.storage.write(params.userId, path, placeholder);

  const head = await params.storage.getNoteHead(params.userId, path);
  if (!head?.currentRevisionId) {
    throw new Error("hosted_write_missing_revision");
  }

  const envelopeV2 = await encryptHostedVaultBody({
    session: params.session,
    userId: params.userId,
    path,
    plaintext: params.plaintext,
    noteId: head.noteId,
    revisionId: head.currentRevisionId,
  });
  if (peekEnvelopeCipherVersion(envelopeV2) !== 2) {
    throw new Error("hosted_write_v2_required");
  }

  const dual = await compareAndSetRawNoteAndRevision(
    params.storage,
    params.userId,
    path,
    head.currentRevisionId,
    placeholder,
    envelopeV2,
  );
  if (dual.status !== "written") {
    throw new HostedV2ResealConflictError(dual);
  }

  return {
    noteId: head.noteId,
    revisionId: head.currentRevisionId,
    envelope: envelopeV2,
  };
}

type HostedCasResealStorage = {
  compareAndSetNoteContent(
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<unknown>;
  compareAndSetRevisionMarkdown(
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ): Promise<unknown>;
  compareAndSetNoteAndRevision?(
    userId: string,
    path: string,
    revisionId: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<VaultDualBlobCasOutcome>;
};

/**
 * After a hosted PUT that stored a placeholder envelope, reseal the live head to v2
 * using atomic dual CAS against the expected placeholder ciphertext.
 */
export async function resealHostedHeadToV2(params: {
  storage: HostedCasResealStorage;
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
  noteId: string;
  revisionId: string;
  expectedPlaceholder: string;
}): Promise<string> {
  const path = normalizeVaultPath(params.path);
  const envelopeV2 = await encryptHostedVaultBody({
    session: params.session,
    userId: params.userId,
    path,
    plaintext: params.plaintext,
    noteId: params.noteId,
    revisionId: params.revisionId,
  });
  if (peekEnvelopeCipherVersion(envelopeV2) !== 2) {
    throw new Error("hosted_write_v2_required");
  }

  let dual: VaultDualBlobCasOutcome;
  if (typeof params.storage.compareAndSetNoteAndRevision === "function") {
    dual = await params.storage.compareAndSetNoteAndRevision(
      params.userId,
      path,
      params.revisionId,
      params.expectedPlaceholder,
      envelopeV2,
    );
  } else {
    // Fallback path still validates both outcomes (never silent success).
    const revisionOutcome = await params.storage.compareAndSetRevisionMarkdown(
      params.userId,
      params.revisionId,
      params.expectedPlaceholder,
      envelopeV2,
    );
    if (revisionOutcome !== "written") {
      throw new HostedV2ResealConflictError({
        status: revisionOutcome === "missing" ? "missing" : "conflict",
        revision: revisionOutcome as "conflict" | "missing",
      });
    }
    const noteOutcome = await params.storage.compareAndSetNoteContent(
      params.userId,
      path,
      params.expectedPlaceholder,
      envelopeV2,
    );
    if (noteOutcome !== "written") {
      throw new HostedV2ResealConflictError({
        status:
          noteOutcome === "missing" || noteOutcome === "deleted"
            ? noteOutcome
            : "conflict",
        note: noteOutcome as "conflict" | "missing" | "deleted",
        revision: "written" as never,
      });
    }
    dual = { status: "written" };
  }
  if (dual.status !== "written") {
    throw new HostedV2ResealConflictError(dual);
  }
  return envelopeV2;
}

export async function decryptHostedVaultBody(params: {
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  content: string;
  noteId?: string;
  revisionId?: string;
}): Promise<string> {
  if (!isEncryptedNoteEnvelope(params.content)) {
    return params.content;
  }
  return decryptNoteContentWithKeyRing({
    keyRing: params.session.decryptKeyRing,
    userId: params.userId,
    path: params.path,
    envelope: params.content,
    ...(params.noteId ? { noteId: params.noteId } : {}),
    ...(params.revisionId ? { revisionId: params.revisionId } : {}),
  });
}

export function requireUnlockedForEncryptedRead(
  content: string,
  unlocked: UnlockedVaultSession | null,
): void {
  if (isEncryptedNoteEnvelope(content) && !unlocked) {
    throw new VaultLockedError("Unlock vault encryption to read encrypted notes");
  }
}
