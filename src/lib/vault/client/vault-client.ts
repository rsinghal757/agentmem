import type { VaultGraph, VaultSearchResult } from "@/types/vault";
import {
  countWords,
  extractWikilinks,
  parseFrontmatter,
} from "@/lib/vault/markdown";
import { normalizeVaultPath } from "@/lib/vault/paths";
import {
  buildVaultGraph,
  getBacklinks,
  type VaultGraphLinkRef,
} from "@/lib/vault/graph";
import { vaultSearch } from "@/lib/vault/search";
import {
  decryptHostedVaultBody,
  encryptHostedVaultBody,
  resealHostedHeadToV2,
  requireUnlockedForEncryptedRead,
} from "@/lib/crypto/hosted-vault-transport";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import type { VaultPersistenceMode } from "./mode";
import { getClientVaultStorage } from "./local-storage";
import { listRecentVaultNotes } from "./recent-notes";
import type { RecentNote } from "./recent-notes";
import {
  enrichHostedRecentNotes,
  type HostedRecentNoteWire,
} from "./hosted-recent-notes";
import { HostedCasVaultStorage } from "./hosted-cas-vault-storage";
import {
  VaultFileNotFoundError,
  VaultNoteAlreadyExistsError,
  VaultRevisionConflictError,
} from "@/lib/vault/errors";
import {
  writeNoteCreateOnly,
  writeNoteWithExpectedRevision,
} from "@/lib/vault/expected-revision-mutation";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { isVaultNoteContentMissing } from "@/lib/vault/retrieval/vault-note-content";
import { hostedStorageFetch } from "@/lib/acceptance/acceptance-fetch";

/** Hosted vault HTTP — Clerk cookies or gated acceptance identity only (never guest headers). */
function vaultFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
  userId?: string | null,
): Promise<Response> {
  return hostedStorageFetch(input, init, userId);
}

export type VaultFileListResponse = { files: string[]; count: number };
export type VaultFileReadResponse = {
  path: string;
  content: string;
  frontmatter: ReturnType<typeof parseFrontmatter>;
  wikilinks: string[];
  wordCount: number;
  noteId?: string | null;
  currentRevisionId?: string | null;
};
export type VaultWriteOptions = {
  /** When set (including null for creates), reject stale concurrent writes. */
  expectedRevisionId?: string | null;
  /** When true, refuse to overwrite an existing live note (atomic create-only). */
  createOnly?: boolean;
};
export type VaultWriteResponse = {
  success: true;
  path: string;
  noteId?: string | null;
  currentRevisionId?: string | null;
};

async function hostedList(
  directory: string,
  recursive: boolean,
): Promise<VaultFileListResponse> {
  const params = new URLSearchParams({
    path: directory,
    recursive: String(recursive),
  });
  const response = await vaultFetch(`/api/vault/files?${params}`);
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error((data as { error?: string }).error || "Failed to list vault files");
  }
  return response.json();
}

async function hostedRead(
  userId: string,
  path: string,
): Promise<VaultFileReadResponse> {
  const response = await vaultFetch(
    "/api/vault/files",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    },
    userId,
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const message = (data as { error?: string }).error || "Failed to read vault file";
    if (response.status === 404) {
      throw new VaultFileNotFoundError(normalizeVaultPath(path));
    }
    throw new Error(message);
  }
  const payload = (await response.json()) as VaultFileReadResponse & {
    encrypted?: boolean;
    noteId?: string | null;
    currentRevisionId?: string | null;
  };
  const session = getVaultKeySession().getUnlocked();
  requireUnlockedForEncryptedRead(payload.content, session);
  const content =
    payload.encrypted || isEncryptedNoteEnvelope(payload.content)
      ? await decryptHostedVaultBody({
          session: session!,
          userId,
          path: payload.path,
          content: payload.content,
          ...(payload.noteId ? { noteId: payload.noteId } : {}),
          ...(payload.currentRevisionId
            ? { revisionId: payload.currentRevisionId }
            : {}),
        })
      : payload.content;
  return {
    path: payload.path,
    content,
    frontmatter: parseFrontmatter(content),
    wikilinks: extractWikilinks(content),
    wordCount: countWords(content),
    noteId: payload.noteId ?? null,
    currentRevisionId: payload.currentRevisionId ?? null,
  };
}

async function localRead(
  userId: string,
  path: string,
): Promise<VaultFileReadResponse> {
  const normalizedPath = normalizeVaultPath(path);
  const storage = getClientVaultStorage();
  const { readVaultNoteSnapshot } = await import("@/lib/vault/note-snapshot");
  const snapshot = await readVaultNoteSnapshot(storage, userId, normalizedPath);
  if (!snapshot || isVaultNoteContentMissing(snapshot.content)) {
    throw new VaultFileNotFoundError(normalizedPath);
  }
  return {
    path: normalizedPath,
    content: snapshot.content,
    frontmatter: parseFrontmatter(snapshot.content),
    wikilinks: extractWikilinks(snapshot.content),
    wordCount: countWords(snapshot.content),
    noteId: snapshot.noteId || null,
    currentRevisionId: snapshot.currentRevisionId,
  };
}

export async function vaultClientListFiles(
  mode: VaultPersistenceMode,
  userId: string,
  directory: string,
  recursive: boolean,
): Promise<VaultFileListResponse> {
  if (mode === "hosted") {
    return hostedList(directory, recursive);
  }
  const files = await getClientVaultStorage().list(userId, directory, recursive);
  return { files, count: files.length };
}

export async function vaultClientReadFile(
  mode: VaultPersistenceMode,
  userId: string,
  path: string,
): Promise<VaultFileReadResponse> {
  if (mode === "hosted") {
    return hostedRead(userId, path);
  }
  return localRead(userId, path);
}

export async function vaultClientWriteFile(
  mode: VaultPersistenceMode,
  userId: string,
  path: string,
  content: string,
  options?: VaultWriteOptions,
): Promise<VaultWriteResponse> {
  const normalizedPath = normalizeVaultPath(path);
  const expectedRevisionId = options?.expectedRevisionId;
  const createOnly = options?.createOnly === true;
  if (mode === "hosted") {
    const session = getVaultKeySession();
    let outbound = content;
    let unlocked = session.getUnlocked();
    if (session.isEncryptionEnabled()) {
      if (!unlocked) {
        throw new Error("Vault encryption is locked");
      }
      // Placeholder seal (v1) until the server assigns note/revision ids.
      outbound = await encryptHostedVaultBody({
        session: unlocked,
        userId,
        path: normalizedPath,
        plaintext: content,
      });
    }
    const response = await vaultFetch(
      "/api/vault/files",
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: normalizedPath,
          content: outbound,
          ...(createOnly ? { createOnly: true } : {}),
          ...(expectedRevisionId !== undefined
            ? { expectedRevisionId }
            : {}),
        }),
      },
      userId,
    );
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        expectedRevisionId?: string | null;
        actualRevisionId?: string | null;
        orphanRevisionId?: string;
        conflictPath?: string;
      };
      if (
        response.status === 409 &&
        (data.code === "NOTE_ALREADY_EXISTS" || data.code === "already_exists")
      ) {
        throw new VaultNoteAlreadyExistsError(normalizedPath);
      }
      if (response.status === 409) {
        throw new VaultRevisionConflictError(
          normalizedPath,
          data.expectedRevisionId ?? expectedRevisionId ?? null,
          data.actualRevisionId ?? null,
          {
            orphanRevisionId: data.orphanRevisionId,
            conflictPath: data.conflictPath,
          },
        );
      }
      throw new Error(data.error || "Failed to write vault file");
    }
    const result = (await response.json()) as VaultWriteResponse;
    if (
      session.isEncryptionEnabled() &&
      unlocked &&
      result.noteId &&
      result.currentRevisionId
    ) {
      const cas = new HostedCasVaultStorage(userId);
      await resealHostedHeadToV2({
        storage: cas,
        session: unlocked,
        userId,
        path: normalizedPath,
        plaintext: content,
        noteId: result.noteId,
        revisionId: result.currentRevisionId,
        expectedPlaceholder: outbound,
      });
    }
    return result;
  }

  const storage = getClientVaultStorage();
  if (createOnly) {
    await writeNoteCreateOnly(storage, userId, normalizedPath, content);
  } else if (expectedRevisionId !== undefined) {
    await writeNoteWithExpectedRevision(
      storage,
      userId,
      normalizedPath,
      content,
      expectedRevisionId,
    );
  } else {
    await storage.write(userId, normalizedPath, content);
  }
  const head = isRevisionCapableStorage(storage)
    ? await storage.getNoteHead(userId, normalizedPath)
    : null;
  return {
    success: true,
    path: normalizedPath,
    currentRevisionId: head?.currentRevisionId ?? null,
    noteId: head?.noteId ?? null,
  };
}

export async function vaultClientDeleteFile(
  mode: VaultPersistenceMode,
  userId: string,
  path: string,
): Promise<void> {
  const normalizedPath = normalizeVaultPath(path);
  if (mode === "hosted") {
    const response = await vaultFetch(
      "/api/vault/files",
      {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: normalizedPath }),
      },
      userId,
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || "Failed to delete vault file");
    }
    return;
  }
  await getClientVaultStorage().delete(userId, normalizedPath);
}

export async function vaultClientSearch(
  mode: VaultPersistenceMode,
  userId: string,
  query: string,
  searchMode: "fulltext" | "semantic" | "hybrid",
  limit: number,
): Promise<{ results: VaultSearchResult[]; count: number }> {
  const { readVaultRetrievalSettings } = await import("@/lib/vault/retrieval/settings");
  const retrieval = readVaultRetrievalSettings();

  if (mode === "hosted") {
    const params = new URLSearchParams({
      q: query,
      mode: searchMode,
      limit: String(limit),
    });
    if (retrieval.localEmbeddingsEnabled) {
      params.set("embeddings", "1");
    }
    const response = await vaultFetch(`/api/vault/search?${params}`, undefined, userId);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || "Search failed");
    }
    const payload = await response.json();
    return payload;
  }
  const storage = getClientVaultStorage();
  const results = await vaultSearch(userId, query, searchMode, limit, storage, {
    embeddingsEnabled: retrieval.localEmbeddingsEnabled,
  });
  return { results, count: results.length };
}

export async function vaultClientGraph(
  mode: VaultPersistenceMode,
  userId: string,
): Promise<VaultGraph> {
  if (mode === "hosted") {
    const response = await vaultFetch("/api/vault/graph", undefined, userId);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || "Failed to load graph");
    }
    return response.json();
  }
  return buildVaultGraph(userId, getClientVaultStorage());
}

export async function vaultClientBacklinks(
  mode: VaultPersistenceMode,
  userId: string,
  path: string,
): Promise<VaultGraphLinkRef[]> {
  if (mode === "hosted") {
    const params = new URLSearchParams({ path });
    const response = await vaultFetch(
      `/api/vault/backlinks?${params}`,
      undefined,
      userId,
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || "Failed to load backlinks");
    }
    const payload = (await response.json()) as { backlinks?: VaultGraphLinkRef[] };
    return payload.backlinks ?? [];
  }
  return getBacklinks(userId, path, getClientVaultStorage());
}

export async function vaultClientRecentNotes(
  mode: VaultPersistenceMode,
  userId: string,
  limit: number,
): Promise<{ notes: RecentNote[] }> {
  if (mode === "hosted") {
    const response = await vaultFetch(
      `/api/vault/recent?limit=${limit}`,
      undefined,
      userId,
    );
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || "Failed to list recent notes");
    }
    const payload = (await response.json()) as { notes: HostedRecentNoteWire[] };
    const session = getVaultKeySession();
    const notes = await enrichHostedRecentNotes(payload.notes, {
      vaultUnlocked: session.getUnlocked() != null,
      readDecrypted: (path) => hostedRead(userId, path),
    });
    return { notes };
  }
  const notes = await listRecentVaultNotes(userId, getClientVaultStorage(), limit);
  return { notes };
}