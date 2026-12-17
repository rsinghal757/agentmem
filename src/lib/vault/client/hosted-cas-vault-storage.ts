import type {
  NoteHead,
  NoteRevision,
  RevisionCapableVaultStorage,
  VaultNoteSnapshot,
} from "@/types/vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { normalizeVaultPath } from "@/lib/vault/paths";
import type {
  VaultDualBlobCasOutcome,
  VaultRawBlobCasOutcome,
} from "@/lib/crypto/vault-raw-blob-cas";
import { acceptanceFetch } from "@/lib/acceptance/acceptance-fetch";

/**
 * Browser-only hosted Postgres adapter for zero-knowledge CAS sealing.
 * Reads/writes ciphertext via authenticated API routes — never sends vault keys.
 */
export class HostedCasVaultStorage implements RevisionCapableVaultStorage {
  constructor(private readonly userId: string) {}

  private apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Accountless local-guest (and acceptance) identity — Clerk cookie auth unchanged.
    return acceptanceFetch(input, init, this.userId);
  }

  private async fetchFileSnapshot(path: string): Promise<{
    content: string;
    noteId: string | null;
    currentRevisionId: string | null;
    path: string;
    updatedAt?: number;
    createdAt?: number;
  } | null> {
    const response = await this.apiFetch("/api/vault/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: normalizeVaultPath(path) }),
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error("hosted_read_failed");
    }
    return (await response.json()) as {
      content: string;
      noteId: string | null;
      currentRevisionId: string | null;
      path: string;
      updatedAt?: number;
      createdAt?: number;
    };
  }

  async readCiphertext(_userId: string, path: string): Promise<string | null> {
    const payload = await this.fetchFileSnapshot(path);
    return payload?.content ?? null;
  }

  async read(userId: string, path: string): Promise<string | null> {
    return this.readCiphertext(userId, path);
  }

  async readNoteSnapshot(
    userId: string,
    path: string,
  ): Promise<VaultNoteSnapshot | null> {
    const payload = await this.fetchFileSnapshot(path);
    if (!payload?.noteId) return null;
    return {
      content: payload.content,
      noteId: payload.noteId,
      currentRevisionId: payload.currentRevisionId,
      createdAt: payload.createdAt ?? Date.now(),
      updatedAt: payload.updatedAt ?? Date.now(),
      path: payload.path,
    };
  }

  async write(): Promise<void> {
    throw new Error("hosted_cas_storage_write_not_supported");
  }

  async delete(): Promise<void> {
    throw new Error("hosted_cas_storage_delete_not_supported");
  }

  async list(userId: string, directory: string, recursive: boolean): Promise<string[]> {
    const params = new URLSearchParams({
      path: directory,
      recursive: String(recursive),
    });
    const response = await this.apiFetch(`/api/vault/files?${params}`);
    if (!response.ok) {
      throw new Error("hosted_list_failed");
    }
    const payload = (await response.json()) as { files?: string[] };
    return payload.files ?? [];
  }

  async exists(userId: string, path: string): Promise<boolean> {
    return (await this.read(userId, path)) !== null;
  }

  async getNoteHead(userId: string, path: string): Promise<NoteHead | null> {
    const snapshot = await this.readNoteSnapshot(userId, path);
    if (!snapshot) return null;
    return {
      userId,
      noteId: snapshot.noteId,
      path: snapshot.path,
      currentRevisionId: snapshot.currentRevisionId,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
    };
  }

  async getNoteHeadById(): Promise<NoteHead | null> {
    throw new Error("hosted_cas_get_note_head_by_id_not_supported");
  }

  async listNoteHeads(): Promise<NoteHead[]> {
    throw new Error("hosted_cas_list_note_heads_not_supported");
  }

  async moveNote(): Promise<NoteHead> {
    throw new Error("hosted_cas_move_not_supported");
  }

  async listRevisions(userId: string, noteId: string): Promise<NoteRevision[]> {
    const response = await this.apiFetch(
      `/api/vault/revisions?noteId=${encodeURIComponent(noteId)}`,
    );
    if (!response.ok) {
      throw new Error("hosted_list_revisions_failed");
    }
    const payload = (await response.json()) as { revisions?: NoteRevision[] };
    return (payload.revisions ?? []).map((revision) => ({
      ...revision,
      markdown: revision.markdown,
    }));
  }

  async listAllRevisionsForUser(_userId: string): Promise<NoteRevision[]> {
    const response = await this.apiFetch("/api/vault/revisions/all");
    if (!response.ok) {
      throw new Error("hosted_list_all_revisions_failed");
    }
    const payload = (await response.json()) as { revisions?: NoteRevision[] };
    return payload.revisions ?? [];
  }

  async getRevision(_userId: string, revisionId: string): Promise<NoteRevision | null> {
    const revisions = await this.listAllRevisionsForUser(this.userId);
    return revisions.find((revision) => revision.revisionId === revisionId) ?? null;
  }

  async compareAndSetNoteContent(
    userId: string,
    path: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<VaultRawBlobCasOutcome> {
    if (!isEncryptedNoteEnvelope(nextContent)) {
      throw new Error("hosted_cas_requires_ciphertext");
    }
    const response = await this.apiFetch("/api/vault/encryption/cas/note", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: normalizeVaultPath(path),
        expectedContent,
        nextContent,
      }),
    });
    if (response.status === 409) {
      const payload = (await response.json().catch(() => ({}))) as {
        outcome?: VaultRawBlobCasOutcome;
      };
      return payload.outcome ?? "conflict";
    }
    if (!response.ok) {
      throw new Error("hosted_note_cas_failed");
    }
    const payload = (await response.json()) as { outcome?: VaultRawBlobCasOutcome };
    return payload.outcome ?? "conflict";
  }

  async compareAndSetRevisionMarkdown(
    userId: string,
    revisionId: string,
    expectedMarkdown: string,
    nextMarkdown: string,
  ): Promise<VaultRawBlobCasOutcome> {
    if (!isEncryptedNoteEnvelope(nextMarkdown)) {
      throw new Error("hosted_cas_requires_ciphertext");
    }
    const response = await this.apiFetch("/api/vault/encryption/cas/revision", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revisionId,
        expectedMarkdown,
        nextMarkdown,
      }),
    });
    if (response.status === 409) {
      const payload = (await response.json().catch(() => ({}))) as {
        outcome?: VaultRawBlobCasOutcome;
      };
      return payload.outcome ?? "conflict";
    }
    if (!response.ok) {
      throw new Error("hosted_revision_cas_failed");
    }
    const payload = (await response.json()) as { outcome?: VaultRawBlobCasOutcome };
    return payload.outcome ?? "conflict";
  }

  async compareAndSetNoteAndRevision(
    userId: string,
    path: string,
    revisionId: string,
    expectedContent: string,
    nextContent: string,
  ): Promise<VaultDualBlobCasOutcome> {
    if (!isEncryptedNoteEnvelope(nextContent)) {
      throw new Error("hosted_cas_requires_ciphertext");
    }
    const response = await this.apiFetch("/api/vault/encryption/cas/head", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        path: normalizeVaultPath(path),
        revisionId,
        expectedContent,
        nextContent,
      }),
    });
    // 409 carries a typed CAS outcome — return it so reseal can recover
    // idempotently when the live blob is already v2.
    if (response.status === 409) {
      const payload = (await response.json().catch(() => ({}))) as {
        outcome?: VaultDualBlobCasOutcome;
      };
      return payload.outcome ?? { status: "conflict" };
    }
    if (!response.ok) {
      throw new Error("hosted_dual_cas_failed");
    }
    const payload = (await response.json()) as { outcome?: VaultDualBlobCasOutcome };
    return payload.outcome ?? { status: "conflict" };
  }

  async restoreRevision(): Promise<NoteHead> {
    throw new Error("hosted_cas_restore_not_supported");
  }

  async applySyncedRevision(): Promise<never> {
    throw new Error("hosted_cas_apply_synced_revision_not_supported");
  }

  async storeOrphanRevision(): Promise<void> {
    throw new Error("hosted_cas_store_orphan_revision_not_supported");
  }

  async commitMergeRevision(): Promise<NoteHead> {
    throw new Error("hosted_cas_commit_merge_not_supported");
  }
}