/**
 * Wave 2 verification follow-up regressions (#82/#84/#85/#86/#87).
 * Issues 1 (atomic CAS), 3 (undo delete), 4 (agent must not skip CAS).
 */
import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { undoAgentEdit, type AgentEditAuditEntry } from "@/lib/agent/agent-edit-audit";
import { VaultRevisionConflictError } from "@/lib/vault/errors";
import {
  deleteNoteWithExpectedRevision,
  restoreRevisionWithExpectedHead,
  writeNoteWithExpectedRevision,
} from "@/lib/vault/expected-revision-mutation";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  executeVaultDelete,
  executeVaultRead,
  executeVaultWrite,
} from "@/lib/vault/vault-tool-executors";
import type { VaultToolExecutorContext } from "@/lib/vault/vault-tool-context";

const NOTE = `---
title: Wave2
tags: []
type: fleeting
created: 2026-01-01
updated: 2026-01-01
---

base body
`;

const EDIT_A = NOTE.replace("base body", "edit from A");
const EDIT_B = NOTE.replace("base body", "edit from B");

describe("Wave2 #87 — atomic expectedRevisionId CAS", () => {
  for (const label of ["memory", "indexeddb"] as const) {
    test(`${label}: concurrent writers expecting same revision — one wins, one conflicts`, async () => {
      const storage =
        label === "memory"
          ? new InMemoryVaultStorage()
          : createTestIndexedDbVaultStorage(indexedDB);
      const userId = `wave2-cas-race-${label}`;
      if (label === "indexeddb") {
        await (storage as ReturnType<typeof createTestIndexedDbVaultStorage>).clear();
      }

      await storage.write(userId, "race.md", NOTE);
      const head = await storage.getNoteHead(userId, "race.md");
      const baseRev = head!.currentRevisionId!;

      const results = await Promise.allSettled([
        writeNoteWithExpectedRevision(storage, userId, "race.md", EDIT_A, baseRev),
        writeNoteWithExpectedRevision(storage, userId, "race.md", EDIT_B, baseRev),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]).toMatchObject({
        status: "rejected",
        reason: expect.any(VaultRevisionConflictError),
      });

      const finalContent = await storage.read(userId, "race.md");
      expect(finalContent === EDIT_A || finalContent === EDIT_B).toBe(true);

      const finalHead = await storage.getNoteHead(userId, "race.md");
      expect(finalHead!.currentRevisionId).not.toBe(baseRev);
    });
  }
});

describe("Wave2 #87 — undo agent delete", () => {
  test("undoing vault_delete restores the prior revision cleanly", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-undo-delete";
    await storage.write(userId, "doomed.md", NOTE);
    const beforeHead = await storage.getNoteHead(userId, "doomed.md");
    const beforeRev = beforeHead!.currentRevisionId!;

    await deleteNoteWithExpectedRevision(storage, userId, "doomed.md", beforeRev);
    const deletedHead = await storage.getNoteHeadById(userId, beforeHead!.noteId);
    expect(deletedHead?.deleted).toBe(true);
    const afterRev = deletedHead!.currentRevisionId!;
    expect(afterRev).toBeTruthy();
    expect(afterRev).not.toBe(beforeRev);

    const entry: AgentEditAuditEntry = {
      id: "audit-del-1",
      userId,
      threadId: "t1",
      toolCallId: "tc-del",
      toolName: "vault_delete",
      path: "doomed.md",
      reason: "agent delete",
      beforeRevisionId: beforeRev,
      afterRevisionId: afterRev,
      noteId: beforeHead!.noteId,
      diffSummary: "deleted",
      approvalStatus: "not_required",
      executionStatus: "succeeded",
      createdAt: Date.now(),
    };

    await undoAgentEdit(entry, storage, userId);
    expect(await storage.read(userId, "doomed.md")).toBe(NOTE);
  });

  test("undo delete rejects when a subsequent write changed the head", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-undo-delete-stale";
    await storage.write(userId, "doomed.md", NOTE);
    const beforeHead = await storage.getNoteHead(userId, "doomed.md");
    const beforeRev = beforeHead!.currentRevisionId!;

    await storage.delete(userId, "doomed.md");
    const deletedHead = await storage.getNoteHeadById(userId, beforeHead!.noteId);
    const afterRev = deletedHead!.currentRevisionId!;

    // Restore then overwrite so the note identity's head is no longer the tombstone.
    await storage.restoreRevision(userId, beforeRev);
    await storage.write(userId, "doomed.md", EDIT_B);
    expect(await storage.read(userId, "doomed.md")).toBe(EDIT_B);

    const entry: AgentEditAuditEntry = {
      id: "audit-del-2",
      userId,
      threadId: "t1",
      toolCallId: "tc-del-2",
      toolName: "vault_delete",
      path: "doomed.md",
      reason: "agent delete",
      beforeRevisionId: beforeRev,
      afterRevisionId: afterRev,
      noteId: beforeHead!.noteId,
      diffSummary: "deleted",
      approvalStatus: "not_required",
      executionStatus: "succeeded",
      createdAt: Date.now(),
    };

    await expect(undoAgentEdit(entry, storage, userId)).rejects.toBeInstanceOf(
      VaultRevisionConflictError,
    );
    expect(await storage.read(userId, "doomed.md")).toBe(EDIT_B);
  });

  test("restoreRevisionWithExpectedHead accepts tombstone as expected head", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-restore-tombstone";
    await storage.write(userId, "t.md", NOTE);
    const before = await storage.getNoteHead(userId, "t.md");
    await storage.delete(userId, "t.md");
    const tombstone = await storage.getNoteHeadById(userId, before!.noteId);
    const restored = await restoreRevisionWithExpectedHead(
      storage,
      userId,
      before!.currentRevisionId!,
      tombstone!.currentRevisionId,
    );
    expect(restored.deleted).toBeFalsy();
    expect(await storage.read(userId, "t.md")).toBe(NOTE);
  });
});

describe("Wave2 #87 — agent cannot skip CAS on existing notes", () => {
  test("vault_write without expectedRevisionId cannot silently overwrite existing note", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-agent-skip-cas";
    await storage.write(userId, "existing.md", NOTE);
    const head = await storage.getNoteHead(userId, "existing.md");

    // Concurrent edit lands first.
    await storage.write(userId, "existing.md", EDIT_B);

    const result = await executeVaultWrite(userId, storage, {
      path: "existing.md",
      content: EDIT_A,
      reason: "agent forgot expectedRevisionId",
      // expectedRevisionId intentionally omitted
    });

    expect(result.success).toBe(false);
    expect(await storage.read(userId, "existing.md")).toBe(EDIT_B);
    // Head must still reflect EDIT_B's revision, not a silent clobber.
    const after = await storage.getNoteHead(userId, "existing.md");
    expect(after!.currentRevisionId).not.toBe(head!.currentRevisionId);
  });

  test("vault_write can create a brand-new note without expectedRevisionId", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-agent-create";
    const result = await executeVaultWrite(userId, storage, {
      path: "brand-new.md",
      content: NOTE,
      reason: "create",
    });
    expect(result.success).toBe(true);
    expect(await storage.read(userId, "brand-new.md")).toBe(NOTE);
  });

  test("vault_write uses session-tracked revision from vault_read when omitted", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-agent-tracked";
    const context: VaultToolExecutorContext = {
      knownRevisions: new Map(),
    };

    await storage.write(userId, "tracked.md", NOTE);
    const read = await executeVaultRead(userId, storage, "tracked.md", context);
    expect(read.found).toBe(true);
    if (!read.found) return;
    expect(context.knownRevisions?.get("tracked.md")).toBe(read.currentRevisionId);

    const result = await executeVaultWrite(
      userId,
      storage,
      {
        path: "tracked.md",
        content: EDIT_A,
        reason: "update from tracked read",
      },
      context,
    );
    expect(result.success).toBe(true);
    expect(await storage.read(userId, "tracked.md")).toBe(EDIT_A);
  });

  test("vault_delete without expectedRevisionId cannot silently delete after concurrent edit", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "wave2-agent-skip-del";
    await storage.write(userId, "keep.md", NOTE);
    await storage.write(userId, "keep.md", EDIT_B);

    const result = await executeVaultDelete(userId, storage, {
      path: "keep.md",
      reason: "agent forgot expectedRevisionId",
    });
    expect(result.success).toBe(false);
    expect(await storage.read(userId, "keep.md")).toBe(EDIT_B);
  });
});
