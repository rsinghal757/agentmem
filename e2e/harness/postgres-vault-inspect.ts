/**
 * Raw Postgres inspection helpers for hardening e2e (hosted vault ciphertext).
 * Uses DATABASE_URL from the Playwright process — never goes through the app UI.
 */
import postgres from "postgres";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";
import { peekEnvelopeCipherVersion } from "@/lib/crypto/note-envelope";

export type VaultNoteRow = {
  path: string;
  noteId: string;
  currentRevisionId: string | null;
  content: string;
};

export type VaultRevisionRow = {
  revisionId: string;
  noteId: string;
  path: string;
  content: string;
};

export type ParsedEnvelopeV2 = {
  v: 2;
  noteId: string;
  revisionId: string;
  keyId: string;
};

function databaseUrl(): string {
  const url =
    process.env.DATABASE_URL ??
    "postgresql://agentmem:agentmem@127.0.0.1:5432/agentmem_e2e_hardening";
  return url;
}

function parseEnvelopeJson(content: string): Record<string, unknown> {
  if (!content.startsWith(VAULT_NOTE_ENVELOPE_PREFIX)) {
    throw new Error("not_encrypted_envelope");
  }
  const payload = content.slice(VAULT_NOTE_ENVELOPE_PREFIX.length);
  const json = Buffer.from(payload, "base64").toString("utf8");
  return JSON.parse(json) as Record<string, unknown>;
}

export function peekEnvelopeV2Bindings(content: string): ParsedEnvelopeV2 {
  const version = peekEnvelopeCipherVersion(content);
  if (version !== 2) {
    throw new Error(`expected_v2_envelope_got_${version}`);
  }
  const inner = parseEnvelopeJson(content);
  if (
    typeof inner.noteId !== "string" ||
    typeof inner.revisionId !== "string" ||
    typeof inner.keyId !== "string"
  ) {
    throw new Error("v2_envelope_missing_bindings");
  }
  return {
    v: 2,
    noteId: inner.noteId,
    revisionId: inner.revisionId,
    keyId: inner.keyId,
  };
}

export async function withVaultSql<T>(
  run: (sql: postgres.Sql) => Promise<T>,
): Promise<T> {
  const sql = postgres(databaseUrl(), { max: 1 });
  try {
    return await run(sql);
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function listHostedNotesForUser(userId: string): Promise<VaultNoteRow[]> {
  return withVaultSql(async (sql) => {
    const rows = await sql<
      Array<{
        path: string;
        note_id: string;
        current_revision_id: string | null;
        content: string;
      }>
    >`select path, note_id, current_revision_id, content
      from vault_notes
      where user_id = ${userId}
      order by path asc`;
    return rows.map((row) => ({
      path: row.path,
      noteId: row.note_id,
      currentRevisionId: row.current_revision_id,
      content: row.content,
    }));
  });
}

export async function listHostedRevisionsForUser(
  userId: string,
): Promise<VaultRevisionRow[]> {
  return withVaultSql(async (sql) => {
    const rows = await sql<
      Array<{
        revision_id: string;
        note_id: string;
        path: string;
        content: string;
      }>
    >`select revision_id, note_id, path, content
      from vault_note_revisions
      where user_id = ${userId}
      order by path asc, created_at asc`;
    return rows.map((row) => ({
      revisionId: row.revision_id,
      noteId: row.note_id,
      path: row.path,
      content: row.content,
    }));
  });
}

export async function countHostedV1Envelopes(userId: string): Promise<{
  heads: number;
  revisions: number;
  total: number;
}> {
  const notes = await listHostedNotesForUser(userId);
  const revisions = await listHostedRevisionsForUser(userId);
  const heads = notes.filter((n) => peekEnvelopeCipherVersion(n.content) === 1).length;
  const revV1 = revisions.filter((r) => peekEnvelopeCipherVersion(r.content) === 1).length;
  return { heads, revisions: revV1, total: heads + revV1 };
}

/** Assert every head + revision is V2 and bindings match Postgres row ids. */
export async function assertAllHostedEnvelopesAreV2Bound(
  userId: string,
): Promise<{ notes: number; revisions: number }> {
  const notes = await listHostedNotesForUser(userId);
  const revisions = await listHostedRevisionsForUser(userId);
  if (notes.length === 0) {
    throw new Error("no_hosted_notes");
  }
  for (const note of notes) {
    if (peekEnvelopeCipherVersion(note.content) === 1) {
      throw new Error(`head_still_v1:${note.path}`);
    }
    const bindings = peekEnvelopeV2Bindings(note.content);
    if (bindings.noteId !== note.noteId) {
      throw new Error(`head_noteId_mismatch:${note.path}`);
    }
    if (!note.currentRevisionId || bindings.revisionId !== note.currentRevisionId) {
      throw new Error(`head_revisionId_mismatch:${note.path}`);
    }
  }
  for (const revision of revisions) {
    if (peekEnvelopeCipherVersion(revision.content) === 1) {
      throw new Error(`revision_still_v1:${revision.revisionId}`);
    }
    const bindings = peekEnvelopeV2Bindings(revision.content);
    if (bindings.noteId !== revision.noteId) {
      throw new Error(`revision_noteId_mismatch:${revision.revisionId}`);
    }
    if (bindings.revisionId !== revision.revisionId) {
      throw new Error(`revision_revisionId_mismatch:${revision.revisionId}`);
    }
  }
  return { notes: notes.length, revisions: revisions.length };
}
