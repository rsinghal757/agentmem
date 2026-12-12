/**
 * Wave 2 / P1-2 regression: concurrent edits must never silently overwrite.
 * expectedRevisionId is enforced on editor saves, agent mutations, approvals,
 * and undo — divergent changes are preserved (orphan branch or conflict copy).
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { undoAgentEdit, type AgentEditAuditEntry } from "@/lib/agent/agent-edit-audit";
import {
  executeApprovedLocalVaultTool,
  type PendingWriteApproval,
} from "@/lib/agent/client-vault-tool-handler";
import { DEFAULT_AGENT_CONTEXT_DISCLOSURE } from "@/lib/agent/permissions/defaults";
import { DEFAULT_AGENT_PERMISSION_POLICY } from "@/lib/agent/permissions/defaults";
import { VaultRevisionConflictError } from "@/lib/vault/errors";
import {
  deleteNoteWithExpectedRevision,
  expectedRevisionMatches,
  restoreRevisionWithExpectedHead,
  writeNoteWithExpectedRevision,
} from "@/lib/vault/expected-revision-mutation";
import { listNoteBranchConflicts } from "@/lib/vault/conflict-detection";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { vaultClientWriteFile } from "@/lib/vault/client/vault-client";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  executeVaultDelete,
  executeVaultRead,
  executeVaultWrite,
} from "@/lib/vault/vault-tool-executors";
import type { RevisionCapableVaultStorage, VaultStorage } from "@/types/vault";

const NOTE = `---
title: Concurrent
tags: []
type: fleeting
created: 2026-01-01
updated: 2026-01-01
---

base body
`;

const EDIT_A = NOTE.replace("base body", "edit from A");
const EDIT_B = NOTE.replace("base body", "edit from B");

async function seedNote(
  storage: RevisionCapableVaultStorage,
  userId: string,
  path = "concurrent.md",
) {
  await storage.write(userId, path, NOTE);
  const head = await storage.getNoteHead(userId, path);
  expect(head?.currentRevisionId).toBeTruthy();
  return { path, head: head! };
}

describe("expected revision CAS — helper contract", () => {
  test("expectedRevisionMatches treats null head as null revision", () => {
    expect(expectedRevisionMatches(null, null)).toBe(true);
    expect(expectedRevisionMatches(null, "rev")).toBe(false);
  });

  for (const label of ["memory", "indexeddb"] as const) {
    test(`${label}: stale write rejects and preserves both versions`, async () => {
      const storage =
        label === "memory"
          ? new InMemoryVaultStorage()
          : createTestIndexedDbVaultStorage(indexedDB);
      const userId = `cas-write-${label}`;
      if (label === "indexeddb") {
        await (storage as ReturnType<typeof createTestIndexedDbVaultStorage>).clear();
      }

      const { path, head } = await seedNote(storage, userId);
      const baseRev = head.currentRevisionId!;

      await storage.write(userId, path, EDIT_B);
      const afterB = await storage.getNoteHead(userId, path);
      expect(afterB!.currentRevisionId).not.toBe(baseRev);

      let conflictErr: VaultRevisionConflictError | null = null;
      try {
        await writeNoteWithExpectedRevision(storage, userId, path, EDIT_A, baseRev);
      } catch (error) {
        expect(error).toBeInstanceOf(VaultRevisionConflictError);
        conflictErr = error as VaultRevisionConflictError;
      }
      expect(conflictErr).not.toBeNull();
      expect(await storage.read(userId, path)).toBe(EDIT_B);

      const preservedOrphan = conflictErr!.preservation.orphanRevisionId;
      const preservedPath = conflictErr!.preservation.conflictPath;
      expect(Boolean(preservedOrphan) || Boolean(preservedPath)).toBe(true);

      if (preservedOrphan) {
        const orphan = await storage.getRevision(userId, preservedOrphan);
        expect(orphan?.markdown).toBe(EDIT_A);
        const branchConflicts = await listNoteBranchConflicts(
          storage,
          userId,
          afterB!.noteId,
        );
        expect(branchConflicts.some((c) => c.branchRevisionId === preservedOrphan)).toBe(
          true,
        );
      }
      if (preservedPath) {
        expect(await storage.read(userId, preservedPath)).toBe(EDIT_A);
      }
    });

    test(`${label}: matching expectedRevisionId writes successfully`, async () => {
      const storage =
        label === "memory"
          ? new InMemoryVaultStorage()
          : createTestIndexedDbVaultStorage(indexedDB);
      const userId = `cas-ok-${label}`;
      if (label === "indexeddb") {
        await (storage as ReturnType<typeof createTestIndexedDbVaultStorage>).clear();
      }
      const { path, head } = await seedNote(storage, userId);
      await writeNoteWithExpectedRevision(
        storage,
        userId,
        path,
        EDIT_A,
        head.currentRevisionId,
      );
      expect(await storage.read(userId, path)).toBe(EDIT_A);
    });

    test(`${label}: stale delete rejects and keeps live note`, async () => {
      const storage =
        label === "memory"
          ? new InMemoryVaultStorage()
          : createTestIndexedDbVaultStorage(indexedDB);
      const userId = `cas-del-${label}`;
      if (label === "indexeddb") {
        await (storage as ReturnType<typeof createTestIndexedDbVaultStorage>).clear();
      }
      const { path, head } = await seedNote(storage, userId);
      const baseRev = head.currentRevisionId!;
      await storage.write(userId, path, EDIT_B);
      await expect(
        deleteNoteWithExpectedRevision(storage, userId, path, baseRev),
      ).rejects.toBeInstanceOf(VaultRevisionConflictError);
      expect(await storage.read(userId, path)).toBe(EDIT_B);
    });

    test(`${label}: undo with stale afterRevisionId rejects and keeps newer edits`, async () => {
      const storage =
        label === "memory"
          ? new InMemoryVaultStorage()
          : createTestIndexedDbVaultStorage(indexedDB);
      const userId = `cas-undo-${label}`;
      if (label === "indexeddb") {
        await (storage as ReturnType<typeof createTestIndexedDbVaultStorage>).clear();
      }
      const { path, head } = await seedNote(storage, userId);
      const beforeRev = head.currentRevisionId!;
      await storage.write(userId, path, EDIT_A);
      const afterAgent = await storage.getNoteHead(userId, path);
      const afterRev = afterAgent!.currentRevisionId!;

      await storage.write(userId, path, EDIT_B);

      await expect(
        restoreRevisionWithExpectedHead(storage, userId, beforeRev, afterRev),
      ).rejects.toBeInstanceOf(VaultRevisionConflictError);
      expect(await storage.read(userId, path)).toBe(EDIT_B);
    });
  }
});

describe("expected revision CAS — editor save path", () => {
  test("vaultClientWriteFile with expectedRevisionId rejects stale local save", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "editor-local";
    setClientVaultStorage(storage);
    const { path, head } = await seedNote(storage, userId);
    const baseRev = head.currentRevisionId!;
    await storage.write(userId, path, EDIT_B);

    await expect(
      vaultClientWriteFile("local", userId, path, EDIT_A, {
        expectedRevisionId: baseRev,
      }),
    ).rejects.toBeInstanceOf(VaultRevisionConflictError);
    expect(await storage.read(userId, path)).toBe(EDIT_B);
  });
});

describe("expected revision CAS — agent mutations", () => {
  test("vault_write with stale expectedRevisionId fails without clobbering", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "agent-write";
    const { path, head } = await seedNote(storage, userId);
    const baseRev = head.currentRevisionId!;
    await storage.write(userId, path, EDIT_B);

    const result = await executeVaultWrite(userId, storage, {
      path,
      content: EDIT_A,
      reason: "stale agent write",
      expectedRevisionId: baseRev,
    });
    expect(result.success).toBe(false);
    expect((result as { conflict?: boolean }).conflict).toBe(true);
    expect(await storage.read(userId, path)).toBe(EDIT_B);
  });

  test("vault_read returns currentRevisionId for CAS writes", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "agent-read";
    const { path, head } = await seedNote(storage, userId);
    const result = await executeVaultRead(userId, storage, path);
    expect(result.found).toBe(true);
    if (result.found) {
      expect(result.currentRevisionId).toBe(head.currentRevisionId);
      expect(result.noteId).toBe(head.noteId);
    }
  });

  test("vault_delete with stale expectedRevisionId fails", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "agent-del";
    const { path, head } = await seedNote(storage, userId);
    const baseRev = head.currentRevisionId!;
    await storage.write(userId, path, EDIT_B);
    const result = await executeVaultDelete(userId, storage, {
      path,
      reason: "stale delete",
      expectedRevisionId: baseRev,
    });
    expect(result.success).toBe(false);
    expect((result as { conflict?: boolean }).conflict).toBe(true);
    expect(await storage.read(userId, path)).toBe(EDIT_B);
  });
});

describe("expected revision CAS — approvals", () => {
  beforeEach(() => {
    setClientVaultStorage(new InMemoryVaultStorage());
  });

  test("approving a pending write after concurrent edit surfaces conflict", async () => {
    const storage = new InMemoryVaultStorage();
    setClientVaultStorage(storage);
    const userId = "approve-cas";
    const { path, head } = await seedNote(storage, userId);
    const baseRev = head.currentRevisionId!;

    const pending: PendingWriteApproval = {
      threadId: "t1",
      toolCallId: "tc-approve",
      originVaultMode: "local",
      originUserId: userId,
      originVaultCacheKey: "local",
      path,
      reason: "agent proposal",
      previousContent: NOTE,
      nextContent: EDIT_A,
      diffSummary: "1 line(s) differ",
      expectedRevisionId: baseRev,
    };

    await storage.write(userId, path, EDIT_B);

    const outputs: unknown[] = [];
    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local",
      threadId: pending.threadId,
      toolCallId: pending.toolCallId,
      toolName: "vault_write",
      input: {
        path,
        content: EDIT_A,
        reason: pending.reason,
        expectedRevisionId: pending.expectedRevisionId,
      },
      permissionPolicy: {
        ...DEFAULT_AGENT_PERMISSION_POLICY,
        requireApprovalForWriteOnExisting: false,
        allowUpdate: true,
        allowCreate: true,
      },
      contextDisclosure: DEFAULT_AGENT_CONTEXT_DISCLOSURE,
      addToolOutput: (payload) => {
        outputs.push(payload);
      },
    });

    expect(await storage.read(userId, path)).toBe(EDIT_B);
    const last = outputs.at(-1) as {
      state?: string;
      output?: { success?: boolean; conflict?: boolean };
      errorText?: string;
    };
    const conflicted =
      last?.state === "output-error" ||
      last?.output?.success === false ||
      last?.output?.conflict === true ||
      (typeof last?.errorText === "string" &&
        last.errorText.includes("vault_revision_conflict"));
    expect(conflicted).toBe(true);
  });
});

describe("expected revision CAS — undo path", () => {
  test("undoAgentEdit rejects when head moved past afterRevisionId", async () => {
    const storage = new InMemoryVaultStorage();
    const userId = "undo-cas";
    const { path, head } = await seedNote(storage, userId);
    const beforeRev = head.currentRevisionId!;
    await storage.write(userId, path, EDIT_A);
    const afterHead = await storage.getNoteHead(userId, path);
    const afterRev = afterHead!.currentRevisionId!;

    const entry: AgentEditAuditEntry = {
      id: "audit-1",
      userId,
      threadId: "t1",
      toolCallId: "tc1",
      toolName: "vault_write",
      path,
      reason: "agent edit",
      beforeRevisionId: beforeRev,
      afterRevisionId: afterRev,
      noteId: afterHead!.noteId,
      diffSummary: "1 line(s) differ",
      approvalStatus: "not_required",
      executionStatus: "succeeded",
      createdAt: Date.now(),
    };

    await storage.write(userId, path, EDIT_B);

    await expect(undoAgentEdit(entry, storage, userId)).rejects.toBeInstanceOf(
      VaultRevisionConflictError,
    );
    expect(await storage.read(userId, path)).toBe(EDIT_B);
  });
});

/** Compile-time / runtime guard that storage helpers remain exported. */
export type _Storage = VaultStorage;
