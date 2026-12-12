import { describe, expect, it } from "bun:test";
import {
  buildLineDiffSummary,
  canUndoAgentEdit,
  sanitizeAgentEditAuditEntryForStorage,
  type AgentEditAuditEntry,
} from "./agent-edit-audit";

describe("buildLineDiffSummary", () => {
  it("summarizes changed lines", () => {
    expect(buildLineDiffSummary("a\nb\n", "a\nc\n")).toContain("differ");
  });
});

describe("sanitizeAgentEditAuditEntryForStorage", () => {
  it("strips plaintext Markdown fields", () => {
    const entry: AgentEditAuditEntry = {
      id: "1",
      userId: "u",
      threadId: null,
      toolCallId: "t",
      toolName: "vault_write",
      path: "a.md",
      reason: "r",
      beforeRevisionId: "before",
      afterRevisionId: "after",
      noteId: "n",
      previousContent: "SECRET",
      nextContent: "SECRET2",
      diffSummary: "1 line(s) differ",
      approvalStatus: "not_required",
      executionStatus: "succeeded",
      createdAt: 1,
    };
    const sanitized = sanitizeAgentEditAuditEntryForStorage(entry);
    expect(sanitized.previousContent).toBeUndefined();
    expect(sanitized.nextContent).toBeUndefined();
    expect(sanitized.beforeRevisionId).toBe("before");
    expect(sanitized.afterRevisionId).toBe("after");
    expect(JSON.stringify(sanitized)).not.toContain("SECRET");
  });
});

describe("canUndoAgentEdit", () => {
  it("allows undo when beforeRevisionId is present on success", () => {
    expect(
      canUndoAgentEdit({
        id: "1",
        userId: "u",
        threadId: null,
        toolCallId: "t",
        toolName: "vault_write",
        path: "a.md",
        reason: "r",
        beforeRevisionId: "before",
        afterRevisionId: "after",
        noteId: "n",
        diffSummary: "1 line(s) differ",
        approvalStatus: "approved",
        executionStatus: "succeeded",
        createdAt: 1,
      }),
    ).toBe(true);
  });

  it("denies undo on failed execution even with beforeRevisionId", () => {
    expect(
      canUndoAgentEdit({
        id: "1",
        userId: "u",
        threadId: null,
        toolCallId: "t",
        toolName: "vault_write",
        path: "a.md",
        reason: "r",
        beforeRevisionId: "before",
        afterRevisionId: null,
        noteId: "n",
        diffSummary: "failed",
        approvalStatus: "denied",
        executionStatus: "failed",
        createdAt: 1,
      }),
    ).toBe(false);
  });
});
