import { NextResponse } from "next/server";
import { getPolicyVaultStorage, getVaultStorage } from "@/lib/vault/storage";
import { isRevisionCapableStorage } from "@/lib/vault/note-revision-engine";
import { hostedVaultReadMetadata } from "@/lib/vault/server/encryption-policy";
import { requireHostedUserId } from "@/lib/auth";
import { normalizeVaultPath } from "@/lib/vault/paths";
import { isVaultNoteContentMissing } from "@/lib/vault/retrieval/vault-note-content";
import {
  VaultNoteAlreadyExistsError,
  VaultRevisionConflictError,
} from "@/lib/vault/errors";
import {
  writeNoteCreateOnly,
  writeNoteWithExpectedRevision,
} from "@/lib/vault/expected-revision-mutation";
import { readVaultNoteSnapshot } from "@/lib/vault/note-snapshot";

/** GET /api/vault/files?path=&recursive=false — List vault files */
export async function GET(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const directory = searchParams.get("path") || "";
  const recursive = searchParams.get("recursive") === "true";

  try {
    const files = await getVaultStorage().list(userId, directory, recursive);
    return NextResponse.json({ files, count: files.length });
  } catch (error) {
    console.error("[Vault Files] Error listing:", error);
    return NextResponse.json(
      { error: "Failed to list vault files" },
      { status: 500 },
    );
  }
}

/** POST /api/vault/files — Read a specific file */
export async function POST(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { path } = await request.json();

  if (!path) {
    return NextResponse.json({ error: "Path is required" }, { status: 400 });
  }

  const normalizedPath = normalizeVaultPath(path);

  try {
    const storage = getVaultStorage();
    const snapshot = await readVaultNoteSnapshot(storage, userId, normalizedPath);
    if (!snapshot || isVaultNoteContentMissing(snapshot.content)) {
      return NextResponse.json({ error: "File not found" }, { status: 404 });
    }

    const meta = hostedVaultReadMetadata(snapshot.content);

    return NextResponse.json({
      path: normalizedPath,
      noteId: snapshot.noteId || null,
      currentRevisionId: snapshot.currentRevisionId,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.updatedAt,
      content: snapshot.content,
      encrypted: meta.encrypted,
      frontmatter: meta.frontmatter,
      wikilinks: meta.wikilinks,
      wordCount: meta.wordCount,
    });
  } catch (error) {
    console.error("[Vault Files] Error reading:", error);
    return NextResponse.json(
      { error: "Failed to read vault file" },
      { status: 500 },
    );
  }
}

/** PUT /api/vault/files — Write/update a file */
export async function PUT(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json();
  const { path, content, expectedRevisionId, createOnly } = body as {
    path?: string;
    content?: string;
    expectedRevisionId?: string | null;
    createOnly?: boolean;
  };

  if (!path || typeof content !== "string") {
    return NextResponse.json(
      { error: "Path and content are required" },
      { status: 400 },
    );
  }

  const normalizedPath = normalizeVaultPath(path);

  try {
    const storage = getPolicyVaultStorage(userId);
    if (createOnly === true) {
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
    const noteHead =
      isRevisionCapableStorage(storage)
        ? await storage.getNoteHead(userId, normalizedPath)
        : null;
    return NextResponse.json({
      success: true,
      path: normalizedPath,
      noteId: noteHead?.noteId ?? null,
      currentRevisionId: noteHead?.currentRevisionId ?? null,
    });
  } catch (error) {
    if (error instanceof VaultNoteAlreadyExistsError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.errorCode,
          conflict: true,
          already_exists: true,
          path: error.path,
        },
        { status: 409 },
      );
    }
    if (error instanceof VaultRevisionConflictError) {
      return NextResponse.json(
        {
          error: error.message,
          conflict: true,
          expectedRevisionId: error.expectedRevisionId,
          actualRevisionId: error.actualRevisionId,
          orphanRevisionId: error.preservation.orphanRevisionId,
          conflictPath: error.preservation.conflictPath,
        },
        { status: 409 },
      );
    }
    if (
      error instanceof Error &&
      (error.name === "HostedPlaintextVaultWriteError" ||
        error.name === "VaultEncryptedPlaintextOverwriteError")
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[Vault Files] Error writing:", error);
    return NextResponse.json(
      { error: "Failed to write vault file" },
      { status: 500 },
    );
  }
}

/** DELETE /api/vault/files — Delete a file */
export async function DELETE(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { path } = await request.json();

  if (!path) {
    return NextResponse.json({ error: "Path is required" }, { status: 400 });
  }

  const normalizedPath = normalizeVaultPath(path);

  try {
    await getVaultStorage().delete(userId, normalizedPath);
    return NextResponse.json({ success: true, path: normalizedPath });
  } catch (error) {
    console.error("[Vault Files] Error deleting:", error);
    return NextResponse.json(
      { error: "Failed to delete vault file" },
      { status: 500 },
    );
  }
}
