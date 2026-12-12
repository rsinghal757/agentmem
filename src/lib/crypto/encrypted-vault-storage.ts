import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
  VaultStorage,
} from "@/types/vault";
import { readVaultNoteSnapshot } from "@/lib/vault/note-snapshot";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "./note-envelope";
import { VaultCryptoEpochGuard } from "./vault-crypto-session-guard";
import { VaultKeySession, VaultLockedError, type UnlockedVaultSession } from "./vault-session";
import { isRevisionCapableStorage, resolveRestoreContent } from "@/lib/vault/note-revision-engine";
import { normalizeVaultPath } from "@/lib/vault/paths";
import {
  GuardedVolatileVaultSearchIndex,
  createVolatileVaultSearchIndex,
  purgePersistedVaultSearchIndex,
  removeEncryptedSearchArtifacts,
  syncVolatileEncryptedSearchDocument,
} from "./encrypted-vault-search";
import type { VaultSearchIndex } from "@/lib/vault/retrieval/types";
import { vaultStorageProvidesSearchIndex } from "@/lib/vault/retrieval/types";
import {
  broadcastVaultMutationSync,
  subscribeVaultMutationInvalidation,
} from "./vault-volatile-search-sync";
import { withEncryptWriteLifecycle } from "./vault-rotation-cancel-coordinator";
import {
  compareAndSetRawNoteAndRevision,
  compareAndSetRawRevisionMarkdown,
  compareAndSetRawVaultBlob,
} from "./vault-raw-blob-cas";
import {
  ENCRYPTED_REVISION_CAS_MAX_ATTEMPTS,
  type RevisionCasCapableStorage,
} from "@/lib/vault/revision-cas";

let beforeEncryptedMoveCommitHookForTests: (() => void | Promise<void>) | null = null;
let beforeEncryptedRestoreCommitHookForTests: (() => void | Promise<void>) | null = null;
let beforeEncryptedV2ResealHookForTests: (() => void | Promise<void>) | null = null;

export function setBeforeEncryptedMoveCommitHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeEncryptedMoveCommitHookForTests = hook;
}

export function setBeforeEncryptedRestoreCommitHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeEncryptedRestoreCommitHookForTests = hook;
}

export function setBeforeEncryptedV2ResealHookForTests(
  hook: (() => void | Promise<void>) | null,
): void {
  beforeEncryptedV2ResealHookForTests = hook;
}

export function resetEncryptedVaultRevisionCasHooksForTests(): void {
  beforeEncryptedMoveCommitHookForTests = null;
  beforeEncryptedRestoreCommitHookForTests = null;
  beforeEncryptedV2ResealHookForTests = null;
}

export type VaultCryptoAccess = {
  encryptionEnabled: () => boolean;
  getUnlockedSession: () => UnlockedVaultSession | null;
  getCryptoEpoch: () => number;
  /**
   * Optional: true when `userId` has a persisted account-scoped encryption
   * binding (wrap + enabled). Used to fail closed on cold-start / unbound
   * sessions instead of treating the vault as plaintext.
   */
  accountEncryptionBound?: (userId: string) => boolean;
};

export function buildVaultCryptoAccess(session: VaultKeySession): VaultCryptoAccess {
  return {
    encryptionEnabled: () => session.isEncryptionEnabled(),
    getUnlockedSession: () => session.getUnlocked(),
    getCryptoEpoch: () => session.getCryptoEpoch(),
  };
}

type RevisionPatchableStorage = RevisionCapableVaultStorage & RevisionCasCapableStorage & {
  previewRestoreTargetPath?: (userId: string, revision: NoteRevision) => Promise<string>;
  restoreRevisionSnapshot?: (
    userId: string,
    revision: NoteRevision,
    revisionId?: string,
    overrides?: { noteContent: string; revisionMarkdown: string },
  ) => Promise<NoteHead>;
  patchRevisionMarkdown?: (
    userId: string,
    revisionId: string,
    markdown: string,
  ) => Promise<void | "written" | "missing">;
  patchNoteContentAtPath?: (
    userId: string,
    path: string,
    content: string,
  ) => Promise<void | "written" | "missing">;
};

/**
 * Transparent encrypt-on-write / decrypt-on-read decorator.
 * Legacy plaintext blobs are preserved until rewritten while encryption is enabled.
 */
export class EncryptedVaultStorage implements VaultStorage, RevisionCapableVaultStorage {
  private readonly volatileSearchBacking = createVolatileVaultSearchIndex();
  private readonly volatileSearchIndex: GuardedVolatileVaultSearchIndex;
  private readonly cryptoGuard: VaultCryptoEpochGuard;
  constructor(
    private readonly inner: VaultStorage,
    private readonly access: VaultCryptoAccess,
  ) {
    this.cryptoGuard = new VaultCryptoEpochGuard(this.access);
    this.volatileSearchIndex = new GuardedVolatileVaultSearchIndex(
      this.volatileSearchBacking,
      () => this.access.getUnlockedSession() != null,
    );
    subscribeVaultMutationInvalidation((userId, paths) => {
      void this.invalidateVolatileSearchFromPeer(userId, paths);
    });
    if (typeof globalThis.window !== "undefined") {
      void import("./vault-session-lock").then(({ subscribeVaultSessionLocked }) => {
        subscribeVaultSessionLocked(() => {
          this.volatileSearchBacking.clear();
        });
      });
    }
  }

  private async invalidateVolatileSearchFromPeer(userId: string, paths: string[]): Promise<void> {
    await this.volatileSearchBacking.clearSearchIndexBackfillComplete(userId);
    for (const path of paths) {
      await this.volatileSearchBacking.remove(userId, path);
    }
  }

  private announceMutation(userId: string, paths: string[]): void {
    if (!this.access.encryptionEnabled()) return;
    broadcastVaultMutationSync(userId, paths);
  }

  /** Drop persisted search plaintext/embeddings when encryption is turned on. */
  async prepareEncryptionAtRest(userId: string): Promise<void> {
    this.volatileSearchBacking.clear();
    await purgePersistedVaultSearchIndex(this.inner, userId);
  }

  getSearchIndex(): VaultSearchIndex {
    if (!this.access.encryptionEnabled()) {
      if (!vaultStorageProvidesSearchIndex(this.inner)) {
        throw new Error("underlying_storage_no_search_index");
      }
      return this.inner.getSearchIndex();
    }
    return this.volatileSearchIndex;
  }

  private revisionInner(): RevisionPatchableStorage {
    if (!isRevisionCapableStorage(this.inner)) {
      throw new Error("underlying_storage_no_revisions");
    }
    return this.inner as RevisionPatchableStorage;
  }

  private requireSession(): UnlockedVaultSession {
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to rewrite path-bound envelopes");
    }
    return session;
  }

  private tryRevisionInner(): RevisionPatchableStorage | null {
    if (!isRevisionCapableStorage(this.inner)) {
      return null;
    }
    return this.inner as RevisionPatchableStorage;
  }

  private async envelopeBindingForPath(
    userId: string,
    path: string,
    revisionId?: string,
  ): Promise<{ noteId: string; revisionId: string }> {
    const inner = this.tryRevisionInner();
    if (inner) {
      const head = await inner.getNoteHead(userId, path);
      if (head) {
        return {
          noteId: head.noteId,
          revisionId: revisionId ?? head.currentRevisionId ?? "",
        };
      }
    }
    return { noteId: "", revisionId: revisionId ?? "" };
  }

  private async decryptRevisionBody(
    userId: string,
    revision: NoteRevision,
  ): Promise<NoteRevision> {
    if (!isEncryptedNoteEnvelope(revision.markdown)) {
      return revision;
    }
    const { epoch, session } = this.cryptoGuard.begin();
    try {
      const markdown = await decryptNoteContentWithKeyRing({
        keyRing: session.decryptKeyRing,
        userId,
        path: revision.path,
        envelope: revision.markdown,
        noteId: revision.noteId,
        revisionId: revision.revisionId,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      return { ...revision, markdown };
    } catch (error) {
      // Delete/move copies can temporarily carry a prior head's v2 seal. Decrypt
      // with the envelope's embedded binding so history remains readable.
      // Never fall back for normal content revisions — that would let a
      // tampering server swap ciphertexts between revisions of the same note.
      if (revision.operation !== "delete" && revision.operation !== "move") {
        throw error instanceof Error ? error : new Error("note_decrypt_failed");
      }
      const markdown = await decryptNoteContentWithKeyRing({
        keyRing: session.decryptKeyRing,
        userId,
        path: revision.path,
        envelope: revision.markdown,
        noteId: revision.noteId,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      return { ...revision, markdown };
    }
  }

  /** Decrypt with old path AAD and re-encrypt with new path AAD (note head or revision row). */
  private async rewrapCiphertextPathBinding(params: {
    userId: string;
    blob: string;
    fromPath: string;
    toPath: string;
    epoch: number;
  }): Promise<string> {
    if (!isEncryptedNoteEnvelope(params.blob)) {
      return params.blob;
    }
    const decryptSession = this.cryptoGuard.assertEpochUnchanged(params.epoch);
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: decryptSession.decryptKeyRing,
      userId: params.userId,
      path: params.fromPath,
      envelope: params.blob,
    });
    const encryptSession = this.cryptoGuard.assertEpochUnchanged(params.epoch);
    return encryptNoteContent({
      vaultKey: encryptSession.vaultKey,
      keyId: encryptSession.keyId,
      userId: params.userId,
      path: params.toPath,
      plaintext,
    });
  }

  private async resealCommittedHeadEnvelopeV2(params: {
    userId: string;
    path: string;
    plaintext: string;
    noteId: string;
    expectedRevisionId: string;
    expectedCommittedContent: string;
    epoch: number;
  }): Promise<void> {
    const path = normalizeVaultPath(params.path);
    const head = await this.revisionInner().getNoteHead(params.userId, path);
    if (!head?.currentRevisionId || head.currentRevisionId !== params.expectedRevisionId) {
      return;
    }

    // Idempotent: already-v2 live head for this revision — never double-encrypt.
    const liveRaw = await this.inner.read(params.userId, path);
    if (liveRaw && peekEnvelopeCipherVersion(liveRaw) === 2) {
      return;
    }
    if (peekEnvelopeCipherVersion(params.expectedCommittedContent) === 2) {
      return;
    }

    const session = this.cryptoGuard.assertEpochUnchanged(params.epoch);
    const envelopeV2 = await encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId: params.userId,
      path,
      plaintext: params.plaintext,
      noteId: params.noteId,
      revisionId: params.expectedRevisionId,
    });
    this.cryptoGuard.assertEpochUnchanged(params.epoch);

    // Prefer atomic dual CAS so an interrupted reseal cannot leave revision v2
    // with note head still on the v1 placeholder.
    await compareAndSetRawNoteAndRevision(
      this.inner,
      params.userId,
      path,
      params.expectedRevisionId,
      params.expectedCommittedContent,
      envelopeV2,
    );
  }

  private async sealPlaintextBlob(params: {
    userId: string;
    path: string;
    plaintext: string;
    epoch: number;
    noteId?: string;
    revisionId?: string;
  }): Promise<string> {
    const session = this.cryptoGuard.assertEpochUnchanged(params.epoch);
    const idBinding =
      params.noteId !== undefined && params.revisionId !== undefined
        ? { noteId: params.noteId, revisionId: params.revisionId }
        : undefined;
    return encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId: params.userId,
      path: params.path,
      plaintext: params.plaintext,
      ...(idBinding ?? {}),
    });
  }

  private assertEncryptionBindingOrUnlocked(userId: string): void {
    if (this.access.encryptionEnabled() && this.access.getUnlockedSession()) {
      return;
    }
    if (this.access.accountEncryptionBound?.(userId)) {
      throw new VaultLockedError(
        "Vault encryption binding is not ready — unlock before vault access",
      );
    }
  }

  /** Fail closed when encryption appears off but the account still has a wrap. */
  private assertPlaintextFallbackAllowed(userId: string): void {
    if (this.access.accountEncryptionBound?.(userId)) {
      throw new VaultLockedError(
        "Vault encryption binding is not ready — unlock before vault access",
      );
    }
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const snapshot = await this.readNoteSnapshot(userId, filePath);
    return snapshot?.content ?? null;
  }

  /**
   * Decrypt using content + note/revision binding from one atomic inner snapshot
   * so AAD cannot tear against a concurrent reseal/write. Also fail-closed when
   * an account wrap is bound but the live session is unbound/locked (cold start).
   */
  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    const snapshot = await readVaultNoteSnapshot(this.inner, userId, path);
    if (!snapshot) return null;
    if (!isEncryptedNoteEnvelope(snapshot.content)) {
      // Prefer fail-closed when an account wrap is bound but the live session
      // is unbound/locked (cold start). Plaintext accounts stay readable.
      this.assertEncryptionBindingOrUnlocked(userId);
      return snapshot;
    }
    // Ciphertext always requires an unlocked key session (fail closed when locked
    // or unbound). Preference may be off after disableEncryption — unlock still
    // decrypts existing envelopes.
    if (!this.access.getUnlockedSession()) {
      throw new VaultLockedError(
        "Vault encryption binding is not ready — unlock before reading ciphertext",
      );
    }
    const { epoch, session } = this.cryptoGuard.begin();
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: session.decryptKeyRing,
      userId,
      path: snapshot.path,
      envelope: snapshot.content,
      ...(snapshot.noteId ? { noteId: snapshot.noteId } : {}),
      ...(snapshot.currentRevisionId
        ? { revisionId: snapshot.currentRevisionId }
        : {}),
    });
    this.cryptoGuard.assertEpochUnchanged(epoch);
    return { ...snapshot, content: plaintext };
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      const existing = await this.inner.read(userId, filePath);
      if (existing != null && isEncryptedNoteEnvelope(existing)) {
        throw new VaultLockedError(
          "Cannot write plaintext over an encrypted note while unbound/locked",
        );
      }
      await this.inner.write(userId, filePath, content);
      return;
    }
    await withEncryptWriteLifecycle(async () => {
      const { epoch, session } = this.cryptoGuard.begin();
      const path = normalizeVaultPath(filePath);
      const placeholder = await encryptNoteContent({
        vaultKey: session.vaultKey,
        keyId: session.keyId,
        userId,
        path,
        plaintext: content,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      await this.inner.write(userId, path, placeholder);
      this.cryptoGuard.assertEpochUnchanged(epoch);

      const head = await this.revisionInner().getNoteHead(userId, path);
      if (head?.currentRevisionId) {
        if (beforeEncryptedV2ResealHookForTests) {
          await beforeEncryptedV2ResealHookForTests();
        }
        await this.resealCommittedHeadEnvelopeV2({
          userId,
          path,
          plaintext: content,
          noteId: head.noteId,
          expectedRevisionId: head.currentRevisionId,
          expectedCommittedContent: placeholder,
          epoch,
        });
      }

      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        path,
        content,
      );
      this.announceMutation(userId, [path]);
    });
  }

  async writeCreateOnly(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    const inner = this.revisionInner();
    if (typeof inner.writeCreateOnly !== "function") {
      throw new Error("underlying_storage_no_create_only_write");
    }
    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      return inner.writeCreateOnly(userId, filePath, content);
    }
    return withEncryptWriteLifecycle(async () => {
      const { epoch, session } = this.cryptoGuard.begin();
      const path = normalizeVaultPath(filePath);
      const placeholder = await encryptNoteContent({
        vaultKey: session.vaultKey,
        keyId: session.keyId,
        userId,
        path,
        plaintext: content,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      const outcome = await inner.writeCreateOnly!(userId, path, placeholder);
      if (outcome !== "created") {
        return outcome;
      }
      this.cryptoGuard.assertEpochUnchanged(epoch);
      const head = await inner.getNoteHead(userId, path);
      if (head?.currentRevisionId) {
        if (beforeEncryptedV2ResealHookForTests) {
          await beforeEncryptedV2ResealHookForTests();
        }
        await this.resealCommittedHeadEnvelopeV2({
          userId,
          path,
          plaintext: content,
          noteId: head.noteId,
          expectedRevisionId: head.currentRevisionId,
          expectedCommittedContent: placeholder,
          epoch,
        });
      }
      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        path,
        content,
      );
      this.announceMutation(userId, [path]);
      return "created";
    });
  }

  async writeWithExpectedRevision(
    userId: string,
    filePath: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    const inner = this.revisionInner();
    if (typeof inner.writeWithExpectedRevision !== "function") {
      throw new Error("underlying_storage_no_expected_revision_write");
    }
    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      return inner.writeWithExpectedRevision(
        userId,
        filePath,
        content,
        expectedRevisionId,
      );
    }
    return withEncryptWriteLifecycle(async () => {
      const { epoch, session } = this.cryptoGuard.begin();
      const path = normalizeVaultPath(filePath);
      const placeholder = await encryptNoteContent({
        vaultKey: session.vaultKey,
        keyId: session.keyId,
        userId,
        path,
        plaintext: content,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      const outcome = await inner.writeWithExpectedRevision!(
        userId,
        path,
        placeholder,
        expectedRevisionId,
      );
      if (outcome !== "written") {
        return outcome;
      }
      this.cryptoGuard.assertEpochUnchanged(epoch);
      const head = await inner.getNoteHead(userId, path);
      if (head?.currentRevisionId) {
        if (beforeEncryptedV2ResealHookForTests) {
          await beforeEncryptedV2ResealHookForTests();
        }
        await this.resealCommittedHeadEnvelopeV2({
          userId,
          path,
          plaintext: content,
          noteId: head.noteId,
          expectedRevisionId: head.currentRevisionId,
          expectedCommittedContent: placeholder,
          epoch,
        });
      }
      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        path,
        content,
      );
      this.announceMutation(userId, [path]);
      return "written";
    });
  }

  async deleteWithExpectedRevision(
    userId: string,
    filePath: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    const inner = this.revisionInner();
    if (typeof inner.deleteWithExpectedRevision !== "function") {
      throw new Error("underlying_storage_no_expected_revision_delete");
    }
    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      return inner.deleteWithExpectedRevision(
        userId,
        filePath,
        expectedRevisionId,
      );
    }

    return withEncryptWriteLifecycle(async () => {
      const { epoch, session } = this.cryptoGuard.begin();
      const normalized = normalizeVaultPath(filePath);
      const rawBefore = await this.inner.read(userId, normalized);
      const headBefore = await inner.getNoteHead(userId, normalized);
      const outcome = await inner.deleteWithExpectedRevision!(
        userId,
        normalized,
        expectedRevisionId,
      );
      if (outcome !== "deleted") {
        return outcome;
      }

      if (
        rawBefore &&
        isEncryptedNoteEnvelope(rawBefore) &&
        headBefore?.noteId
      ) {
        const deletedHead = await inner.getNoteHeadById(userId, headBefore.noteId);
        const deleteRevisionId = deletedHead?.currentRevisionId;
        if (deleteRevisionId) {
          const plaintext = await decryptNoteContentWithKeyRing({
            keyRing: session.decryptKeyRing,
            userId,
            path: normalized,
            envelope: rawBefore,
            noteId: headBefore.noteId,
          });
          this.cryptoGuard.assertEpochUnchanged(epoch);
          const envelopeV2 = await encryptNoteContent({
            vaultKey: session.vaultKey,
            keyId: session.keyId,
            userId,
            path: normalized,
            plaintext,
            noteId: headBefore.noteId,
            revisionId: deleteRevisionId,
          });
          this.cryptoGuard.assertEpochUnchanged(epoch);
          await compareAndSetRawRevisionMarkdown(
            this.inner,
            userId,
            deleteRevisionId,
            rawBefore,
            envelopeV2,
          );
        }
      }

      await removeEncryptedSearchArtifacts(
        this.volatileSearchIndex,
        this.inner,
        userId,
        normalized,
      );
      this.announceMutation(userId, [normalized]);
      return "deleted";
    });
  }

  private async encryptRevisionForAtRest(
    userId: string,
    revision: NoteRevision,
  ): Promise<NoteRevision> {
    if (!this.access.encryptionEnabled()) {
      return revision;
    }
    const { epoch } = this.cryptoGuard.begin();
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError();
    }
    const normalizedPath = normalizeVaultPath(revision.path);
    const envelope = await encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId,
      path: normalizedPath,
      plaintext: revision.markdown,
      noteId: revision.noteId,
      revisionId: revision.revisionId,
    });
    this.cryptoGuard.assertEpochUnchanged(epoch);
    return { ...revision, markdown: envelope };
  }

  async storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void> {
    const inner = this.revisionInner();
    if (!this.access.encryptionEnabled()) {
      await inner.storeOrphanRevision(userId, revision);
      return;
    }
    await withEncryptWriteLifecycle(async () => {
      const sealed = await this.encryptRevisionForAtRest(userId, revision);
      await inner.storeOrphanRevision(userId, sealed);
    });
  }

  async commitMergeRevision(
    userId: string,
    commit: import("@/lib/vault/revision-cas").MergeRevisionCommit,
  ): Promise<NoteHead> {
    const inner = this.revisionInner();
    if (!this.access.encryptionEnabled()) {
      return inner.commitMergeRevision(userId, commit);
    }
    return withEncryptWriteLifecycle(async () => {
      const { epoch } = this.cryptoGuard.begin();
      const path = normalizeVaultPath(commit.path);
      const sealedContent = await this.sealPlaintextBlob({
        userId,
        path,
        plaintext: commit.noteContent,
        epoch,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);
      // Same plaintext → same placeholder so post-commit v2 reseal CAS matches both rows.
      const sealedRevision =
        commit.revisionMarkdown === commit.noteContent
          ? sealedContent
          : await this.sealPlaintextBlob({
              userId,
              path,
              plaintext: commit.revisionMarkdown,
              epoch,
            });
      const head = await inner.commitMergeRevision(userId, {
        ...commit,
        path,
        noteContent: sealedContent,
        revisionMarkdown: sealedRevision,
      });
      if (head.currentRevisionId) {
        if (sealedRevision === sealedContent) {
          await this.resealCommittedHeadEnvelopeV2({
            userId,
            path: head.path,
            plaintext: commit.noteContent,
            noteId: head.noteId,
            expectedRevisionId: head.currentRevisionId,
            expectedCommittedContent: sealedContent,
            epoch,
          });
        } else {
          const session = this.cryptoGuard.assertEpochUnchanged(epoch);
          const noteV2 = await encryptNoteContent({
            vaultKey: session.vaultKey,
            keyId: session.keyId,
            userId,
            path: head.path,
            plaintext: commit.noteContent,
            noteId: head.noteId,
            revisionId: head.currentRevisionId,
          });
          const revisionV2 = await encryptNoteContent({
            vaultKey: session.vaultKey,
            keyId: session.keyId,
            userId,
            path: head.path,
            plaintext: commit.revisionMarkdown,
            noteId: head.noteId,
            revisionId: head.currentRevisionId,
          });
          await compareAndSetRawRevisionMarkdown(
            this.inner,
            userId,
            head.currentRevisionId,
            sealedRevision,
            revisionV2,
          );
          await compareAndSetRawVaultBlob(
            this.inner,
            userId,
            head.path,
            sealedContent,
            noteV2,
          );
        }
      }
      this.announceMutation(userId, [path]);
      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        path,
        commit.noteContent,
      );
      return head;
    });
  }

  private async afterEncryptedInboundApply(
    userId: string,
    revision: NoteRevision,
    outcome: "applied" | "conflict",
  ): Promise<"applied" | "conflict"> {
    if (outcome === "conflict") {
      return outcome;
    }
    const normalizedPath = normalizeVaultPath(revision.path);
    if (revision.operation === "delete") {
      await removeEncryptedSearchArtifacts(
        this.volatileSearchIndex,
        this.inner,
        userId,
        normalizedPath,
      );
      const fromPath = revision.meta?.fromPath;
      const paths = [normalizedPath];
      if (typeof fromPath === "string" && fromPath.length > 0) {
        paths.push(normalizeVaultPath(fromPath));
      }
      this.announceMutation(userId, paths);
      return outcome;
    }
    if (revision.operation === "move") {
      const fromPath = revision.meta?.fromPath;
      if (typeof fromPath === "string" && fromPath.length > 0) {
        await removeEncryptedSearchArtifacts(
          this.volatileSearchIndex,
          this.inner,
          userId,
          normalizeVaultPath(fromPath),
        );
      }
    }
    await syncVolatileEncryptedSearchDocument(
      this.volatileSearchIndex,
      this.inner,
      userId,
      normalizedPath,
      revision.markdown,
      revision.timestamp,
    );
    this.announceMutation(userId, [normalizedPath]);
    return outcome;
  }

  async applySyncedRevision(userId: string, revision: NoteRevision) {
    const inner = this.revisionInner();
    if (!this.access.encryptionEnabled()) {
      return inner.applySyncedRevision(userId, revision);
    }
    return withEncryptWriteLifecycle(async () => {
      const sealed = await this.encryptRevisionForAtRest(userId, revision);
      const outcome = await inner.applySyncedRevision(userId, sealed);
      return this.afterEncryptedInboundApply(userId, revision, outcome);
    });
  }

  async delete(userId: string, filePath: string): Promise<void> {
    const normalized = normalizeVaultPath(filePath);
    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      await this.inner.delete(userId, normalized);
      return;
    }

    await withEncryptWriteLifecycle(async () => {
      const { epoch, session } = this.cryptoGuard.begin();
      const rawBefore = await this.inner.read(userId, normalized);
      const headBefore = await this.revisionInner().getNoteHead(userId, normalized);
      await this.inner.delete(userId, normalized);

      if (
        rawBefore &&
        isEncryptedNoteEnvelope(rawBefore) &&
        headBefore?.noteId
      ) {
        const deletedHead = await this.revisionInner().getNoteHeadById(
          userId,
          headBefore.noteId,
        );
        const deleteRevisionId = deletedHead?.currentRevisionId;
        if (deleteRevisionId) {
          const plaintext = await decryptNoteContentWithKeyRing({
            keyRing: session.decryptKeyRing,
            userId,
            path: normalized,
            envelope: rawBefore,
            noteId: headBefore.noteId,
          });
          this.cryptoGuard.assertEpochUnchanged(epoch);
          const envelopeV2 = await encryptNoteContent({
            vaultKey: session.vaultKey,
            keyId: session.keyId,
            userId,
            path: normalized,
            plaintext,
            noteId: headBefore.noteId,
            revisionId: deleteRevisionId,
          });
          this.cryptoGuard.assertEpochUnchanged(epoch);
          await compareAndSetRawRevisionMarkdown(
            this.inner,
            userId,
            deleteRevisionId,
            rawBefore,
            envelopeV2,
          );
        }
      }

      await removeEncryptedSearchArtifacts(
        this.volatileSearchIndex,
        this.inner,
        userId,
        normalized,
      );
      this.announceMutation(userId, [normalized]);
    });
  }

  async list(
    userId: string,
    directory: string,
    recursive: boolean,
  ): Promise<string[]> {
    return this.inner.list(userId, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    return this.inner.exists(userId, filePath);
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    return this.revisionInner().getNoteHead(userId, path);
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    return this.revisionInner().getNoteHeadById(userId, noteId);
  }

  async listNoteHeads(userId: string): Promise<NoteHead[]> {
    return this.revisionInner().listNoteHeads(userId);
  }

  async moveNote(userId: string, fromPath: string, toPath: string): Promise<NoteHead> {
    const from = normalizeVaultPath(fromPath);
    const to = normalizeVaultPath(toPath);

    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      const head = await this.revisionInner().moveNote(userId, from, to);
      return head;
    }

    return withEncryptWriteLifecycle(async () => this.moveNoteEncrypted(userId, from, to));
  }

  private async moveNoteEncrypted(
    userId: string,
    from: string,
    to: string,
  ): Promise<NoteHead> {
    const inner = this.revisionInner();
    for (let attempt = 0; attempt < ENCRYPTED_REVISION_CAS_MAX_ATTEMPTS; attempt++) {
      const { epoch } = this.cryptoGuard.begin();
      const rawAtSource = await inner.read(userId, from);
      this.cryptoGuard.assertEpochUnchanged(epoch);
      if (rawAtSource == null) {
        throw new Error(`Cannot move missing note: ${from}`);
      }

      let noteContent = rawAtSource;
      let revisionMarkdown = rawAtSource;
      if (isEncryptedNoteEnvelope(rawAtSource)) {
        noteContent = await this.rewrapCiphertextPathBinding({
          userId,
          blob: rawAtSource,
          fromPath: from,
          toPath: to,
          epoch,
        });
        revisionMarkdown = noteContent;
      } else {
        noteContent = await this.sealPlaintextBlob({
          userId,
          path: to,
          plaintext: rawAtSource,
          epoch,
        });
        revisionMarkdown = noteContent;
      }

      this.cryptoGuard.assertEpochUnchanged(epoch);
      if (beforeEncryptedMoveCommitHookForTests) {
        await beforeEncryptedMoveCommitHookForTests();
      }

      let head: NoteHead;
      if (typeof inner.moveNoteCas === "function") {
        const result = await inner.moveNoteCas(userId, from, to, {
          expectedSourceContent: rawAtSource,
          noteContent,
          revisionMarkdown,
        });
        if (!result.ok) {
          if (result.reason === "source_conflict") {
            continue;
          }
          if (result.reason === "missing_source") {
            throw new Error(`Cannot move missing note: ${from}`);
          }
          throw new Error(`Target path already exists: ${to}`);
        }
        head = result.head;
      } else {
        head = await inner.moveNote(userId, from, to, {
          noteContent,
          revisionMarkdown,
        });
      }
      this.cryptoGuard.assertEpochUnchanged(epoch);

      const plaintext = await this.read(userId, to);
      if (plaintext !== null && head.currentRevisionId) {
        await this.resealCommittedHeadEnvelopeV2({
          userId,
          path: to,
          plaintext,
          noteId: head.noteId,
          expectedRevisionId: head.currentRevisionId,
          expectedCommittedContent: noteContent,
          epoch,
        });
        await syncVolatileEncryptedSearchDocument(
          this.volatileSearchIndex,
          this.inner,
          userId,
          to,
          plaintext,
          head.updatedAt,
        );
      }
      await removeEncryptedSearchArtifacts(this.volatileSearchIndex, this.inner, userId, from);
      this.announceMutation(userId, [from, to]);
      return head;
    }
    throw new Error("vault_encrypted_move_cas_exhausted");
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    const revisions = await this.revisionInner().listRevisions(userId, noteId);
    return Promise.all(revisions.map((revision) => this.decryptRevisionBody(userId, revision)));
  }

  async listAllRevisionsForUser(userId: string): Promise<NoteRevision[]> {
    const revisions = await this.revisionInner().listAllRevisionsForUser(userId);
    return Promise.all(revisions.map((revision) => this.decryptRevisionBody(userId, revision)));
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    const raw = await this.revisionInner().getRevision(userId, revisionId);
    if (!raw) return null;
    return this.decryptRevisionBody(userId, raw);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const inner = this.revisionInner();
    const raw = await inner.getRevision(userId, revisionId);
    if (!raw) {
      throw new Error(`Revision not found: ${revisionId}`);
    }

    if (!this.access.encryptionEnabled()) {
      this.assertPlaintextFallbackAllowed(userId);
      const decrypted = await this.decryptRevisionBody(userId, raw);
      if (typeof inner.restoreRevisionSnapshot !== "function") {
        throw new Error("underlying_storage_no_restore_snapshot");
      }
      return inner.restoreRevisionSnapshot(userId, decrypted, revisionId);
    }

    return withEncryptWriteLifecycle(async () =>
      this.restoreRevisionEncrypted(userId, revisionId, inner, raw),
    );
  }

  private async restoreRevisionEncrypted(
    userId: string,
    revisionId: string,
    inner: RevisionPatchableStorage,
    raw: NoteRevision,
  ): Promise<NoteHead> {
    if (typeof inner.restoreRevisionSnapshot !== "function") {
      throw new Error("underlying_storage_no_restore_snapshot");
    }
    if (typeof inner.previewRestoreTargetPath !== "function") {
      throw new Error("underlying_storage_no_restore_preview");
    }

    for (let attempt = 0; attempt < ENCRYPTED_REVISION_CAS_MAX_ATTEMPTS; attempt++) {
      const { epoch } = this.cryptoGuard.begin();
      const decrypted = await this.decryptRevisionBody(userId, raw);
      this.cryptoGuard.assertEpochUnchanged(epoch);

      const plaintext = resolveRestoreContent(decrypted);
      const targetPath = await inner.previewRestoreTargetPath(userId, decrypted);
      this.cryptoGuard.assertEpochUnchanged(epoch);
      const sealed = await this.sealPlaintextBlob({
        userId,
        path: targetPath,
        plaintext,
        epoch,
      });
      this.cryptoGuard.assertEpochUnchanged(epoch);

      if (beforeEncryptedRestoreCommitHookForTests) {
        await beforeEncryptedRestoreCommitHookForTests();
      }

      let head: NoteHead;
      if (typeof inner.restoreRevisionSnapshotCas === "function") {
        const result = await inner.restoreRevisionSnapshotCas(userId, decrypted, revisionId, {
          expectedTargetPath: targetPath,
          aadPath: targetPath,
          noteContent: sealed,
          revisionMarkdown: sealed,
        });
        if (!result.ok) {
          if (result.reason === "target_mismatch") {
            continue;
          }
          throw new Error(`restore_snapshot_cas_failed:${result.reason}`);
        }
        head = result.head;
      } else {
        head = await inner.restoreRevisionSnapshot(userId, decrypted, revisionId, {
          noteContent: sealed,
          revisionMarkdown: sealed,
        });
      }
      this.cryptoGuard.assertEpochUnchanged(epoch);
      if (head.currentRevisionId) {
        await this.resealCommittedHeadEnvelopeV2({
          userId,
          path: head.path,
          plaintext,
          noteId: head.noteId,
          expectedRevisionId: head.currentRevisionId,
          expectedCommittedContent: sealed,
          epoch,
        });
      }

      const readBack = await this.read(userId, head.path);
      if (readBack !== plaintext) {
        continue;
      }

      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        head.path,
        plaintext,
        head.updatedAt,
      );
      this.announceMutation(userId, [head.path]);
      return head;
    }
    throw new Error("vault_encrypted_restore_cas_exhausted");
  }

  /** Delegates to IndexedDB metadata for recent-note ordering (no decryption). */
  async listWithUpdatedAt(userId: string): Promise<{ path: string; updatedAt: number }[]> {
    const inner = this.inner as {
      listWithUpdatedAt?: (uid: string) => Promise<{ path: string; updatedAt: number }[]>;
    };
    if (typeof inner.listWithUpdatedAt !== "function") {
      throw new Error("underlying_storage_no_updated_at");
    }
    return inner.listWithUpdatedAt(userId);
  }

  getUnderlyingStorage(): VaultStorage {
    return this.inner;
  }

  /** Re-encrypt a stored envelope from a previous keyId (rotation helper). */
  async rewrapStoredEnvelope(params: {
    userId: string;
    path: string;
    oldVaultKey: Uint8Array;
    oldKeyId: string;
    newSession: UnlockedVaultSession;
  }): Promise<void> {
    const raw = await this.inner.read(params.userId, params.path);
    if (!raw || !isEncryptedNoteEnvelope(raw)) {
      return;
    }
    const snapshot = raw;
    const plaintext = await decryptNoteContent({
      vaultKey: params.oldVaultKey,
      expectedKeyId: params.oldKeyId,
      userId: params.userId,
      path: params.path,
      envelope: raw,
    });
    const binding = await this.envelopeBindingForPath(params.userId, params.path);
    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path: params.path,
      plaintext,
      noteId: binding.noteId,
      revisionId: binding.revisionId,
    });
    await compareAndSetRawVaultBlob(
      this.inner,
      params.userId,
      params.path,
      snapshot,
      envelope,
    );
  }
}