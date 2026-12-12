import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
  VaultStorage,
} from "@/types/vault";
import { isEncryptedNoteEnvelope, peekEnvelopeKeyId } from "@/lib/crypto/note-envelope";
import { getVaultEncryptionSettingsStorage } from "@/lib/vault/encryption-settings-storage";
import { isRevisionCapableStorage, restoreDestinationPath } from "@/lib/vault/note-revision-engine";
import {
  HostedPlaintextVaultWriteError,
  VaultEncryptedEnvelopeKeyMismatchError,
  VaultEncryptedPlaintextOverwriteError,
  VaultServerEncryptedNoteError,
} from "./vault-encryption-errors";

/**
 * Server-side vault storage guard for a single user. Enforces hosted ciphertext
 * policy on writes and refuses to expose encrypted bodies to server agents/tools.
 */
export class EncryptionPolicyVaultStorage implements VaultStorage {
  constructor(
    private readonly inner: VaultStorage,
    private readonly userId: string,
  ) {}

  private revisionInner(): RevisionCapableVaultStorage {
    if (!isRevisionCapableStorage(this.inner)) {
      throw new Error("underlying_storage_no_revisions");
    }
    return this.inner;
  }

  private async ciphertextRequired(): Promise<boolean> {
    const settings = await getVaultEncryptionSettingsStorage().getSettings(this.userId);
    return settings?.atRestEncryptionEnabled ?? false;
  }

  private assertUser(userId: string): void {
    if (userId !== this.userId) {
      throw new Error("vault_user_scope_mismatch");
    }
  }

  async assertWriteAllowed(path: string, content: string): Promise<void> {
    const existing = await this.inner.read(this.userId, path);
    if (existing && isEncryptedNoteEnvelope(existing) && !isEncryptedNoteEnvelope(content)) {
      throw new VaultEncryptedPlaintextOverwriteError();
    }
    if ((await this.ciphertextRequired()) && !isEncryptedNoteEnvelope(content)) {
      throw new HostedPlaintextVaultWriteError();
    }
  }

  private async assertEnvelopeKeyMatchesLiveNote(path: string, content: string): Promise<void> {
    if (!isEncryptedNoteEnvelope(content)) return;
    const existing = await this.inner.read(this.userId, path);
    if (!existing || !isEncryptedNoteEnvelope(existing)) return;
    const liveKeyId = peekEnvelopeKeyId(existing);
    const incomingKeyId = peekEnvelopeKeyId(content);
    if (liveKeyId && incomingKeyId && liveKeyId !== incomingKeyId) {
      throw new VaultEncryptedEnvelopeKeyMismatchError();
    }
  }

  async read(userId: string, filePath: string): Promise<string | null> {
    this.assertUser(userId);
    const content = await this.inner.read(userId, filePath);
    if (content && isEncryptedNoteEnvelope(content)) {
      throw new VaultServerEncryptedNoteError();
    }
    return content;
  }

  /** Raw ciphertext read for HTTP responses that decrypt client-side. */
  async readCiphertext(userId: string, filePath: string): Promise<string | null> {
    this.assertUser(userId);
    return this.inner.read(userId, filePath);
  }

  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    this.assertUser(userId);
    const inner = this.revisionInner();
    if (typeof inner.readNoteSnapshot !== "function") {
      return null;
    }
    const snapshot = await inner.readNoteSnapshot(userId, path);
    if (snapshot && isEncryptedNoteEnvelope(snapshot.content)) {
      throw new VaultServerEncryptedNoteError();
    }
    return snapshot;
  }

  /** Ciphertext snapshot for hosted API responses (decrypt client-side). */
  async readCiphertextSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    this.assertUser(userId);
    const inner = this.revisionInner();
    if (typeof inner.readNoteSnapshot === "function") {
      return inner.readNoteSnapshot(userId, path);
    }
    return null;
  }

  async write(userId: string, filePath: string, content: string): Promise<void> {
    this.assertUser(userId);
    await this.assertWriteAllowed(filePath, content);
    await this.assertEnvelopeKeyMatchesLiveNote(filePath, content);
    await this.inner.write(userId, filePath, content);
  }

  /**
   * Atomic CAS write — delegates to the underlying storage after encryption
   * policy checks so hosted PUT / agent paths do not fall back to non-atomic
   * read-then-write.
   */
  async writeWithExpectedRevision(
    userId: string,
    filePath: string,
    content: string,
    expectedRevisionId: string | null,
  ): Promise<"written" | "conflict"> {
    this.assertUser(userId);
    await this.assertWriteAllowed(filePath, content);
    await this.assertEnvelopeKeyMatchesLiveNote(filePath, content);
    const inner = this.revisionInner();
    if (typeof inner.writeWithExpectedRevision !== "function") {
      throw new Error("underlying_storage_no_expected_revision_write");
    }
    return inner.writeWithExpectedRevision(
      userId,
      filePath,
      content,
      expectedRevisionId,
    );
  }

  /** Atomic create-only — never overwrites an existing live note path. */
  async writeCreateOnly(
    userId: string,
    filePath: string,
    content: string,
  ): Promise<"created" | "already_exists"> {
    this.assertUser(userId);
    await this.assertWriteAllowed(filePath, content);
    await this.assertEnvelopeKeyMatchesLiveNote(filePath, content);
    const inner = this.revisionInner();
    if (typeof inner.writeCreateOnly !== "function") {
      throw new Error("underlying_storage_no_create_only_write");
    }
    return inner.writeCreateOnly(userId, filePath, content);
  }

  async delete(userId: string, filePath: string): Promise<void> {
    this.assertUser(userId);
    await this.inner.delete(userId, filePath);
  }

  /** Atomic CAS delete — delegates to the underlying storage. */
  async deleteWithExpectedRevision(
    userId: string,
    filePath: string,
    expectedRevisionId: string | null,
  ): Promise<"deleted" | "conflict"> {
    this.assertUser(userId);
    const inner = this.revisionInner();
    if (typeof inner.deleteWithExpectedRevision !== "function") {
      throw new Error("underlying_storage_no_expected_revision_delete");
    }
    return inner.deleteWithExpectedRevision(
      userId,
      filePath,
      expectedRevisionId,
    );
  }

  async list(userId: string, directory: string, recursive: boolean): Promise<string[]> {
    this.assertUser(userId);
    return this.inner.list(userId, directory, recursive);
  }

  async exists(userId: string, filePath: string): Promise<boolean> {
    this.assertUser(userId);
    return this.inner.exists(userId, filePath);
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    this.assertUser(userId);
    return this.revisionInner().getNoteHead(userId, path);
  }

  async getNoteHeadById(userId: string, noteId: string): Promise<NoteHead | null> {
    this.assertUser(userId);
    return this.revisionInner().getNoteHeadById(userId, noteId);
  }

  async listNoteHeads(userId: string): Promise<NoteHead[]> {
    this.assertUser(userId);
    return this.revisionInner().listNoteHeads(userId);
  }

  async moveNote(userId: string, fromPath: string, toPath: string): Promise<NoteHead> {
    this.assertUser(userId);
    return this.revisionInner().moveNote(userId, fromPath, toPath);
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    this.assertUser(userId);
    const revisions = await this.revisionInner().listRevisions(userId, noteId);
    for (const revision of revisions) {
      if (revision.markdown && isEncryptedNoteEnvelope(revision.markdown)) {
        throw new VaultServerEncryptedNoteError();
      }
    }
    return revisions;
  }

  async getRevision(userId: string, revisionId: string): Promise<NoteRevision | null> {
    this.assertUser(userId);
    const revision = await this.revisionInner().getRevision(userId, revisionId);
    if (revision?.markdown && isEncryptedNoteEnvelope(revision.markdown)) {
      throw new VaultServerEncryptedNoteError();
    }
    return revision;
  }

  async listAllRevisionsForUser(userId: string): Promise<NoteRevision[]> {
    this.assertUser(userId);
    return this.revisionInner().listAllRevisionsForUser(userId);
  }

  async patchRevisionMarkdown(
    userId: string,
    revisionId: string,
    markdown: string,
  ): Promise<"written" | "missing"> {
    this.assertUser(userId);
    if ((await this.ciphertextRequired()) && !isEncryptedNoteEnvelope(markdown)) {
      throw new HostedPlaintextVaultWriteError();
    }
    const inner = this.revisionInner() as {
      patchRevisionMarkdown?: (
        uid: string,
        rid: string,
        md: string,
      ) => Promise<void | "written" | "missing">;
    };
    if (typeof inner.patchRevisionMarkdown !== "function") {
      throw new Error("underlying_storage_no_revision_patch");
    }
    const result = await inner.patchRevisionMarkdown(userId, revisionId, markdown);
    return result === "missing" ? "missing" : "written";
  }

  async restoreRevision(userId: string, revisionId: string): Promise<NoteHead> {
    this.assertUser(userId);
    const inner = this.revisionInner();
    const revision = await inner.getRevision(userId, revisionId);
    if (!revision) {
      throw new Error(`Revision not found: ${revisionId}`);
    }

    const liveHead = await inner.getNoteHeadById(userId, revision.noteId);
    const targetPath = restoreDestinationPath(liveHead, revision.path);
    const bodyToWrite = revision.markdown;

    await this.assertWriteAllowed(targetPath, bodyToWrite);
    await this.assertEnvelopeKeyMatchesLiveNote(targetPath, bodyToWrite);

    return inner.restoreRevision(userId, revisionId);
  }

  async storeOrphanRevision(userId: string, revision: NoteRevision): Promise<void> {
    this.assertUser(userId);
    await this.revisionInner().storeOrphanRevision(userId, revision);
  }

  async applySyncedRevision(
    userId: string,
    revision: NoteRevision,
  ): Promise<import("@/lib/vault/sync-apply-cas").SyncApplyResult> {
    this.assertUser(userId);
    return this.revisionInner().applySyncedRevision(userId, revision);
  }

  async commitMergeRevision(
    userId: string,
    commit: import("@/lib/vault/revision-cas").MergeRevisionCommit,
  ): Promise<NoteHead> {
    this.assertUser(userId);
    await this.assertWriteAllowed(commit.path, commit.noteContent);
    return this.revisionInner().commitMergeRevision(userId, commit);
  }
}

export function isEncryptionPolicyVaultStorage(
  storage: VaultStorage,
): storage is EncryptionPolicyVaultStorage {
  return storage instanceof EncryptionPolicyVaultStorage;
}