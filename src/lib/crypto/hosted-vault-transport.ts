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
import { VAULT_NOTE_ENVELOPE_PREFIX } from "./constants";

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

type HostedResealReadableStorage = HostedCasResealStorage & {
  read?(userId: string, path: string): Promise<string | null>;
  readCiphertext?(userId: string, path: string): Promise<string | null>;
  getRevision?(
    userId: string,
    revisionId: string,
  ): Promise<{ markdown: string | null; noteId?: string } | null>;
  getNoteHead?(
    userId: string,
    path: string,
  ): Promise<{ currentRevisionId: string | null; noteId: string } | null>;
};

async function readLiveHeadCiphertext(
  storage: HostedResealReadableStorage,
  userId: string,
  path: string,
): Promise<string | null> {
  if (typeof storage.readCiphertext === "function") {
    return storage.readCiphertext(userId, path);
  }
  if (typeof storage.read === "function") {
    return storage.read(userId, path);
  }
  return null;
}

/** True when ciphertext is already a v2 envelope (never double-encrypt). */
export function isAlreadyHostedV2Envelope(
  envelope: string | null | undefined,
): boolean {
  if (!envelope || !isEncryptedNoteEnvelope(envelope)) return false;
  if (!envelope.startsWith(VAULT_NOTE_ENVELOPE_PREFIX)) return false;
  return peekEnvelopeCipherVersion(envelope) === 2;
}

/**
 * After a hosted PUT that stored a placeholder envelope, reseal the live head to v2
 * using atomic dual CAS against the expected placeholder ciphertext.
 *
 * Idempotent / recoverable:
 * - Already-v2 live head+revision for the same ids → success (no double-encrypt)
 * - CAS conflict where live blobs are already the target v2 → success
 * - Never encrypts an existing v2 envelope as plaintext
 */
export async function resealHostedHeadToV2(params: {
  storage: HostedResealReadableStorage;
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
  noteId: string;
  revisionId: string;
  expectedPlaceholder: string;
}): Promise<string> {
  const path = normalizeVaultPath(params.path);

  // Idempotent short-circuit: live head already v2 and readable under target ids.
  const liveHead = await readLiveHeadCiphertext(params.storage, params.userId, path);
  if (liveHead && peekEnvelopeCipherVersion(liveHead) === 2) {
    try {
      await decryptHostedVaultBody({
        session: params.session,
        userId: params.userId,
        path,
        content: liveHead,
        noteId: params.noteId,
        revisionId: params.revisionId,
      });
      return liveHead;
    } catch {
      // Fall through — wrong binding / corrupt; attempt reseal from plaintext.
    }
  }

  // Never treat an already-v2 blob as plaintext input to encrypt again.
  if (peekEnvelopeCipherVersion(params.expectedPlaceholder) === 2) {
    return params.expectedPlaceholder;
  }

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
      // Recoverable: revision may already be v2 from a prior interrupted attempt.
      const recovered = await tryRecoverAlreadyV2AfterConflict({
        storage: params.storage,
        session: params.session,
        userId: params.userId,
        path,
        noteId: params.noteId,
        revisionId: params.revisionId,
        envelopeV2,
      });
      if (recovered) return recovered;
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
      const recovered = await tryRecoverAlreadyV2AfterConflict({
        storage: params.storage,
        session: params.session,
        userId: params.userId,
        path,
        noteId: params.noteId,
        revisionId: params.revisionId,
        envelopeV2,
      });
      if (recovered) return recovered;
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
    const recovered = await tryRecoverAlreadyV2AfterConflict({
      storage: params.storage,
      session: params.session,
      userId: params.userId,
      path,
      noteId: params.noteId,
      revisionId: params.revisionId,
      envelopeV2,
    });
    if (recovered) return recovered;
    throw new HostedV2ResealConflictError(dual);
  }
  return envelopeV2;
}

async function tryRecoverAlreadyV2AfterConflict(params: {
  storage: HostedResealReadableStorage;
  session: UnlockedVaultSession;
  userId: string;
  path: string;
  noteId: string;
  revisionId: string;
  envelopeV2: string;
}): Promise<string | null> {
  void params.envelopeV2;
  const liveHead = await readLiveHeadCiphertext(
    params.storage,
    params.userId,
    params.path,
  );

  // Asymmetric heal only: tip revision already v2 from an interrupted sequential
  // reseal while the note head is still v1. CAS the note head only onto the live
  // v2 tip — dual CAS cannot express different expected blobs per side.
  //
  // Critical: refuse when live head has advanced to a newer revision. Blindly
  // accepting any live v1 note as the CAS expected value would overwrite a
  // newer write with the stale tip ciphertext (mismatched AAD) and still
  // report success.
  if (
    liveHead &&
    peekEnvelopeCipherVersion(liveHead) === 1 &&
    typeof params.storage.compareAndSetNoteContent === "function" &&
    typeof params.storage.getRevision === "function"
  ) {
    if (typeof params.storage.getNoteHead === "function") {
      const liveNoteHead = await params.storage.getNoteHead(
        params.userId,
        params.path,
      );
      if (
        !liveNoteHead ||
        liveNoteHead.currentRevisionId !== params.revisionId
      ) {
        throw new HostedV2ResealConflictError({
          status: "conflict",
          note: "conflict",
        });
      }
    }
    const rev = await params.storage.getRevision(params.userId, params.revisionId);
    const liveRevision = rev?.markdown ?? null;
    if (liveRevision && peekEnvelopeCipherVersion(liveRevision) === 2) {
      try {
        await decryptHostedVaultBody({
          session: params.session,
          userId: params.userId,
          path: params.path,
          content: liveRevision,
          noteId: params.noteId,
          revisionId: params.revisionId,
        });
      } catch {
        return null;
      }
      // Re-check head immediately before CAS so a concurrent write cannot race
      // the earlier getNoteHead check.
      if (typeof params.storage.getNoteHead === "function") {
        const headBeforeCas = await params.storage.getNoteHead(
          params.userId,
          params.path,
        );
        if (
          !headBeforeCas ||
          headBeforeCas.currentRevisionId !== params.revisionId
        ) {
          throw new HostedV2ResealConflictError({
            status: "conflict",
            note: "conflict",
          });
        }
      }
      const noteOutcome = await params.storage.compareAndSetNoteContent(
        params.userId,
        params.path,
        liveHead,
        liveRevision,
      );
      if (noteOutcome === "written") return liveRevision;
    }
    return null;
  }

  if (!liveHead || peekEnvelopeCipherVersion(liveHead) !== 2) {
    return null;
  }
  try {
    await decryptHostedVaultBody({
      session: params.session,
      userId: params.userId,
      path: params.path,
      content: liveHead,
      noteId: params.noteId,
      revisionId: params.revisionId,
    });
    return liveHead;
  } catch {
    return null;
  }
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
