"use client";

import {
  decryptNoteContent,
  encryptNoteContent,
  peekEnvelopeCipherVersion,
} from "@/lib/crypto/note-envelope";
import { getVaultKeySession } from "@/lib/crypto/vault-session";
import { hostedStorageFetch } from "@/lib/acceptance/acceptance-fetch";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { HostedCasVaultStorage } from "./hosted-cas-vault-storage";
import {
  readV1V2MigrationRuntimeSnapshot,
  setV1V2MigrationInterruptAfterForTests,
  type V1V2MigrationRuntimeSnapshot,
} from "./v1-v2-migration-lifecycle";

/**
 * Browser E2E surface for interrupted hosted V1→V2 resume.
 *
 * Inert unless `NEXT_PUBLIC_E2E_HARDENING_V1V2=1` is baked into the client
 * bundle (hardening runner / CI only). Never enables interrupt hooks in
 * ordinary production builds.
 */
export function isV1V2MigrationE2EHooksEnabled(): boolean {
  return process.env.NEXT_PUBLIC_E2E_HARDENING_V1V2 === "1";
}

export type AgentmemV1V2E2EHooks = {
  setV1V2MigrationInterruptAfter: (n: number | null) => void;
  readV1V2MigrationRuntimeSnapshot: () => V1V2MigrationRuntimeSnapshot;
  /**
   * Seed leftover V1 envelopes on hosted Postgres via the real PUT /api/vault/files
   * path (production V1 encrypt without note/revision ids — no V2 reseal).
   * Writes twice so both the live head and a historical revision stay V1.
   */
  seedHostedV1NoteWithHistory: (params: {
    path: string;
    headPlaintext: string;
    historyPlaintext: string;
  }) => Promise<{ noteId: string; headRevisionId: string; historyRevisionId: string }>;
  /**
   * Decrypt every hosted head + revision for the given paths via HostedCasVaultStorage
   * (production CAS transport) and return plaintext bodies.
   */
  readHostedNotePlaintexts: (paths: string[]) => Promise<
    Array<{
      path: string;
      head: string;
      revisions: Array<{ revisionId: string; plaintext: string; cipherVersion: 1 | 2 | null }>;
    }>
  >;
};

declare global {
  interface Window {
    __agentmemE2E?: AgentmemV1V2E2EHooks;
  }
}

async function putHostedCiphertext(path: string, content: string): Promise<{
  noteId: string;
  currentRevisionId: string;
}> {
  const response = await hostedStorageFetch("/api/vault/files", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: normalizeVaultPath(path), content }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`hosted_v1_seed_put_failed:${response.status}:${body}`);
  }
  const payload = (await response.json()) as {
    noteId?: string | null;
    currentRevisionId?: string | null;
  };
  if (!payload.noteId || !payload.currentRevisionId) {
    throw new Error("hosted_v1_seed_missing_ids");
  }
  return {
    noteId: payload.noteId,
    currentRevisionId: payload.currentRevisionId,
  };
}

async function seedHostedV1NoteWithHistory(params: {
  path: string;
  headPlaintext: string;
  historyPlaintext: string;
}): Promise<{ noteId: string; headRevisionId: string; historyRevisionId: string }> {
  const { getActiveAccountUserId } = await import("@/lib/account/account-scope");
  const { readOfflineVaultUserId } = await import("@/lib/vault/client/offline-vault-user");
  const activeUserId = getActiveAccountUserId() ?? readOfflineVaultUserId();
  if (!activeUserId) {
    throw new Error("hosted_v1_seed_requires_user");
  }
  const unlocked = getVaultKeySession().requireUnlocked();
  const path = normalizeVaultPath(params.path);

  const historyEnvelope = await encryptNoteContent({
    vaultKey: unlocked.vaultKey,
    keyId: unlocked.keyId,
    userId: activeUserId,
    path,
    plaintext: params.historyPlaintext,
  });
  if (peekEnvelopeCipherVersion(historyEnvelope) !== 1) {
    throw new Error("hosted_v1_seed_history_not_v1");
  }
  const first = await putHostedCiphertext(path, historyEnvelope);

  const headEnvelope = await encryptNoteContent({
    vaultKey: unlocked.vaultKey,
    keyId: unlocked.keyId,
    userId: activeUserId,
    path,
    plaintext: params.headPlaintext,
  });
  if (peekEnvelopeCipherVersion(headEnvelope) !== 1) {
    throw new Error("hosted_v1_seed_head_not_v1");
  }
  const second = await putHostedCiphertext(path, headEnvelope);
  if (second.noteId !== first.noteId) {
    throw new Error("hosted_v1_seed_note_id_drift");
  }

  return {
    noteId: second.noteId,
    headRevisionId: second.currentRevisionId,
    historyRevisionId: first.currentRevisionId,
  };
}

async function readHostedNotePlaintexts(paths: string[]): Promise<
  Array<{
    path: string;
    head: string;
    revisions: Array<{ revisionId: string; plaintext: string; cipherVersion: 1 | 2 | null }>;
  }>
> {
  const { getActiveAccountUserId } = await import("@/lib/account/account-scope");
  const { readOfflineVaultUserId } = await import("@/lib/vault/client/offline-vault-user");
  const userId = getActiveAccountUserId() ?? readOfflineVaultUserId();
  if (!userId) {
    throw new Error("hosted_readback_requires_user");
  }
  const unlocked = getVaultKeySession().requireUnlocked();
  const storage = new HostedCasVaultStorage(userId);
  const out: Array<{
    path: string;
    head: string;
    revisions: Array<{ revisionId: string; plaintext: string; cipherVersion: 1 | 2 | null }>;
  }> = [];

  for (const rawPath of paths) {
    const path = normalizeVaultPath(rawPath);
    const snapshot = await storage.readNoteSnapshot(userId, path);
    if (!snapshot?.noteId || !snapshot.currentRevisionId) {
      throw new Error(`hosted_readback_missing_head:${path}`);
    }
    const head = await decryptNoteContent({
      vaultKey: unlocked.vaultKey,
      userId,
      path,
      envelope: snapshot.content,
      noteId: snapshot.noteId,
      revisionId: snapshot.currentRevisionId,
    });
    const revisions = await storage.listRevisions(userId, snapshot.noteId);
    if (revisions.length < 1) {
      throw new Error(`hosted_readback_no_revisions:${path}`);
    }
    const decodedRevisions: Array<{
      revisionId: string;
      plaintext: string;
      cipherVersion: 1 | 2 | null;
    }> = [];
    for (const revision of revisions) {
      if (!revision.markdown) {
        throw new Error(`hosted_readback_empty_revision:${revision.revisionId}`);
      }
      const cipherVersion = peekEnvelopeCipherVersion(revision.markdown);
      const plaintext = await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: revision.path,
        envelope: revision.markdown,
        noteId: revision.noteId,
        revisionId: revision.revisionId,
      });
      decodedRevisions.push({
        revisionId: revision.revisionId,
        plaintext,
        cipherVersion,
      });
    }
    out.push({ path, head, revisions: decodedRevisions });
  }
  return out;
}

/** Install `window.__agentmemE2E` when the hardening V1→V2 flag is set. */
export function installV1V2MigrationE2EHooks(): void {
  if (typeof window === "undefined") return;
  if (!isV1V2MigrationE2EHooksEnabled()) {
    if (window.__agentmemE2E) {
      delete window.__agentmemE2E;
    }
    return;
  }
  window.__agentmemE2E = {
    setV1V2MigrationInterruptAfter: setV1V2MigrationInterruptAfterForTests,
    readV1V2MigrationRuntimeSnapshot,
    seedHostedV1NoteWithHistory,
    readHostedNotePlaintexts,
  };
}
