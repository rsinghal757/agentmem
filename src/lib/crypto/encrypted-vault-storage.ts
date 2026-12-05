import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultStorage,
} from "@/types/vault";
import {
  decryptNoteContent,
  decryptNoteContentWithKeyRing,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "./note-envelope";
import { VaultLockedError, type UnlockedVaultSession } from "./vault-session";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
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

export type VaultCryptoAccess = {
  encryptionEnabled: () => boolean;
  getUnlockedSession: () => UnlockedVaultSession | null;
};

type RevisionPatchableStorage = RevisionCapableVaultStorage & {
  restoreRevisionSnapshot?: (
    userId: string,
    revision: NoteRevision,
    revisionId?: string,
  ) => Promise<NoteHead>;
  patchRevisionMarkdown?: (userId: string, revisionId: string, markdown: string) => Promise<void>;
  patchNoteContentAtPath?: (userId: string, path: string, content: string) => Promise<void>;
};

/**
 * Transparent encrypt-on-write / decrypt-on-read decorator.
 * Legacy plaintext blobs are preserved until rewritten while encryption is enabled.
 */
export class EncryptedVaultStorage implements VaultStorage, RevisionCapableVaultStorage {
  private readonly volatileSearchBacking = createVolatileVaultSearchIndex();
  private readonly volatileSearchIndex: GuardedVolatileVaultSearchIndex;

  constructor(
    private readonly inner: VaultStorage,
    private readonly access: VaultCryptoAccess,
  ) {
    this.volatileSearchIndex = new GuardedVolatileVaultSearchIndex(
      this.volatileSearchBacking,
      () => this.access.getUnlockedSession() != null,
    );
    if (typeof globalThis.window !== "undefined") {
      void import("./vault-session-lock").then(({ subscribeVaultSessionLocked }) => {
        subscribeVaultSessionLocked(() => {
          this.volatileSearchBacking.clear();
        });
      });
    }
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

  private async decryptRevisionBody(
    userId: string,
    revision: NoteRevision,
  ): Promise<NoteRevision> {
    if (!isEncryptedNoteEnvelope(revision.markdown)) {
      return revision;
    }
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to read encrypted revisions");
    }
    const markdown = await decryptNoteContentWithKeyRing({
      keyRing: session.decryptKeyRing,
      userId,
      path: revision.path,
      envelope: revision.markdown,
    });
    return { ...revision, markdown };
  }

  private requireSession(): UnlockedVaultSession {
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to rewrite path-bound envelopes");
    }
    return session;
  }

  /** Decrypt with old path AAD and re-encrypt with new path AAD (note head or revision row). */
  private async rewrapCiphertextPathBinding(params: {
    userId: string;
    blob: string;
    fromPath: string;
    toPath: string;
  }): Promise<string> {
    if (!isEncryptedNoteEnvelope(params.blob)) {
      return params.blob;
    }
    const session = this.requireSession();
    const plaintext = await decryptNoteContentWithKeyRing({
      keyRing: session.decryptKeyRing,
      userId: params.userId,
      path: params.fromPath,
      envelope: params.blob,
    });
    return await encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId: params.userId,
      path: params.toPath,
      plaintext,
    });
  }

  private async sealPlaintextBlob(params: {
    userId: string;
    path: string;
    plaintext: string;
  }): Promise<string> {
    const session = this.requireSession();
    return encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId: params.userId,
      path: params.path,
      plaintext: params.plaintext,
    });
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    const raw = await this.inner.read(userId, filePath);
    if (raw == null) return null;
    if (!isEncryptedNoteEnvelope(raw)) {
      return raw;
    }
    const session = this.access.getUnlockedSession();
    if (!session) {
      throw new VaultLockedError("Unlock vault encryption to read encrypted notes");
    }
    return decryptNoteContentWithKeyRing({
      keyRing: session.decryptKeyRing,
      userId,
      path: filePath,
      envelope: raw,
    });
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    if (!this.access.encryptionEnabled()) {
      await this.inner.write(userId, filePath, content);
      return;
    }
    const session = this.requireSession();
    const envelope = await encryptNoteContent({
      vaultKey: session.vaultKey,
      keyId: session.keyId,
      userId,
      path: filePath,
      plaintext: content,
    });
    await this.inner.write(userId, filePath, envelope);
    await syncVolatileEncryptedSearchDocument(
      this.volatileSearchIndex,
      this.inner,
      userId,
      filePath,
      content,
    );
  }

  async delete(userId: string, filePath: string): Promise<void> {
    await this.inner.delete(userId, filePath);
    if (this.access.encryptionEnabled()) {
      await removeEncryptedSearchArtifacts(this.volatileSearchIndex, this.inner, userId, filePath);
    }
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
      return this.revisionInner().moveNote(userId, from, to);
    }

    this.requireSession();
    const inner = this.revisionInner();
    const rawAtSource = await inner.read(userId, from);
    if (!rawAtSource) {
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
      });
      revisionMarkdown = noteContent;
    } else {
      noteContent = await this.sealPlaintextBlob({ userId, path: to, plaintext: rawAtSource });
      revisionMarkdown = noteContent;
    }

    const head = await inner.moveNote(userId, from, to, {
      noteContent,
      revisionMarkdown,
    });

    const plaintext = await this.read(userId, to);
    if (plaintext) {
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

    return head;
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    const revisions = await this.revisionInner().listRevisions(userId, noteId);
    return Promise.all(revisions.map((revision) => this.decryptRevisionBody(userId, revision)));
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    const raw = await this.revisionInner().getRevision(userId, revisionId);
    if (!raw) return null;
    return this.decryptRevisionBody(userId, raw);
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    const raw = await this.revisionInner().getRevision(userId, revisionId);
    if (!raw) {
      throw new Error(`Revision not found: ${revisionId}`);
    }
    if (this.access.encryptionEnabled()) {
      this.requireSession();
    }
    const decrypted = await this.decryptRevisionBody(userId, raw);
    const inner = this.revisionInner();
    if (typeof inner.restoreRevisionSnapshot !== "function") {
      throw new Error("underlying_storage_no_restore_snapshot");
    }
    const head = await inner.restoreRevisionSnapshot(userId, decrypted, revisionId);
    await this.sealNoteAndRevisionAtRest(userId, head.path, head.currentRevisionId);
    const plaintext = await this.read(userId, head.path);
    if (plaintext && this.access.encryptionEnabled()) {
      await syncVolatileEncryptedSearchDocument(
        this.volatileSearchIndex,
        this.inner,
        userId,
        head.path,
        plaintext,
        head.updatedAt,
      );
    }
    return head;
  }

  private async sealNoteAndRevisionAtRest(
    userId: string,
    path: string,
    revisionId: string | null,
  ): Promise<void> {
    if (!this.access.encryptionEnabled() || !revisionId) return;
    const session = this.access.getUnlockedSession();
    if (!session) return;
    const inner = this.revisionInner();
    const rawNote = await inner.read(userId, path);
    if (rawNote && !isEncryptedNoteEnvelope(rawNote)) {
      const envelope = await encryptNoteContent({
        vaultKey: session.vaultKey,
        keyId: session.keyId,
        userId,
        path,
        plaintext: rawNote,
      });
      if (inner.patchNoteContentAtPath) {
        await inner.patchNoteContentAtPath(userId, path, envelope);
      } else {
        await inner.write(userId, path, envelope);
      }
    }
    const rawRev = await inner.getRevision(userId, revisionId);
    if (rawRev && !isEncryptedNoteEnvelope(rawRev.markdown)) {
      const envelope = await encryptNoteContent({
        vaultKey: session.vaultKey,
        keyId: session.keyId,
        userId,
        path: rawRev.path,
        plaintext: rawRev.markdown,
      });
      if (inner.patchRevisionMarkdown) {
        await inner.patchRevisionMarkdown(userId, revisionId, envelope);
      }
    }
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
    const plaintext = await decryptNoteContent({
      vaultKey: params.oldVaultKey,
      expectedKeyId: params.oldKeyId,
      userId: params.userId,
      path: params.path,
      envelope: raw,
    });
    const envelope = await encryptNoteContent({
      vaultKey: params.newSession.vaultKey,
      keyId: params.newSession.keyId,
      userId: params.userId,
      path: params.path,
      plaintext,
    });
    await this.inner.write(params.userId, params.path, envelope);
  }
}