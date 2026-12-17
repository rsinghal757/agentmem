/**
 * Regression for mvp-15-step step-13 undo flake:
 * navigating away before the void undo handler finishes left the agent edit
 * in place. The panel now exposes a completion signal; delayed undo proves the
 * legacy ideas/smoke wait would pass while restore is still in flight.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import { Window } from "happy-dom";
import { createElement } from "react";
import type { AgentEditAuditEntry } from "@/lib/agent/agent-edit-audit";
import {
  AGENT_EDIT_UNDO_RESTORED_MESSAGE,
  AGENT_EDIT_UNDO_RESTORING_MESSAGE,
} from "@/lib/agent/agent-edit-undo-ui";
import {
  installMemoryAgentEditAuditStore,
  MemoryAgentEditAuditStore,
} from "@/lib/agent/test-memory-agent-audit-store";
import { setAgentEditAuditStore } from "@/lib/vault/agent-audit-indexeddb";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";

const TEST_USER_ID = "local-guest:audit-panel-undo";
const NOTE_PATH = "ideas/smoke.md";
const AFTER_BODY =
  "# Smoke\n\nAcceptance stub update for undo coverage.\n";
const BEFORE_BODY = "# Smoke\n\nLinks [[other]] and talks about quantum notes.\n";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocalStorage = globalThis.localStorage;

const dom = new Window();
Object.assign(globalThis as object, {
  window: dom.window,
  document: dom.document,
  localStorage: dom.window.localStorage,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

mock.module("@/components/workspace/VaultModeProvider", () => ({
  useVaultMode: () => ({
    mode: "local",
    setMode: async () => {},
    userId: TEST_USER_ID,
    vaultCacheKey: `local:${TEST_USER_ID}:lk0`,
    vaultLockEpoch: 0,
  }),
}));

type ReactDomClient = typeof import("react-dom/client");
type ReactModule = typeof import("react");

let createRoot: ReactDomClient["createRoot"];
let act: ReactModule["act"];
let AgentEditAuditPanel: typeof import("./AgentEditAuditPanel").AgentEditAuditPanel;

beforeAll(async () => {
  const [reactDom, react, panel] = await Promise.all([
    import("react-dom/client"),
    import("react"),
    import("./AgentEditAuditPanel"),
  ]);
  createRoot = reactDom.createRoot;
  act = react.act;
  AgentEditAuditPanel = panel.AgentEditAuditPanel;
});

afterAll(() => {
  Object.assign(globalThis as object, {
    window: originalWindow,
    document: originalDocument,
    localStorage: originalLocalStorage,
  });
  setAgentEditAuditStore(null);
  setClientVaultStorage(null);
});

async function seedEditedNote(
  storage: InMemoryVaultStorage,
): Promise<AgentEditAuditEntry> {
  await storage.write(TEST_USER_ID, NOTE_PATH, BEFORE_BODY);
  const beforeHead = await storage.getNoteHead(TEST_USER_ID, NOTE_PATH);
  expect(beforeHead?.currentRevisionId).toBeTruthy();
  await storage.writeWithExpectedRevision(
    TEST_USER_ID,
    NOTE_PATH,
    AFTER_BODY,
    beforeHead!.currentRevisionId,
  );
  const afterHead = await storage.getNoteHead(TEST_USER_ID, NOTE_PATH);
  expect(afterHead?.currentRevisionId).toBeTruthy();
  expect(afterHead!.currentRevisionId).not.toBe(beforeHead!.currentRevisionId);

  return {
    id: "audit-1",
    userId: TEST_USER_ID,
    threadId: "thread-1",
    toolCallId: "tool-1",
    createdAt: Date.now(),
    path: NOTE_PATH,
    toolName: "vault_write",
    reason: "acceptance stub",
    approvalStatus: "not_required",
    executionStatus: "succeeded",
    diffSummary: "1 line(s) differ",
    beforeRevisionId: beforeHead!.currentRevisionId,
    afterRevisionId: afterHead!.currentRevisionId,
    noteId: afterHead!.noteId,
  };
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("AgentEditAuditPanel undo completion signal", () => {
  let mountTarget: ReturnType<typeof dom.document.createElement>;
  let root: ReturnType<ReactDomClient["createRoot"]>;
  let auditStore: MemoryAgentEditAuditStore;
  let storage: InMemoryVaultStorage;

  beforeEach(async () => {
    delete process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    auditStore = installMemoryAgentEditAuditStore();
    storage = new InMemoryVaultStorage();
    const entry = await seedEditedNote(storage);
    await auditStore.append(entry);
    setClientVaultStorage(storage);
    mountTarget = dom.document.createElement("div");
    dom.document.body.appendChild(
      mountTarget as unknown as Parameters<typeof dom.document.body.appendChild>[0],
    );
    root = createRoot(mountTarget as unknown as HTMLElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    mountTarget.remove();
    setAgentEditAuditStore(null);
    setClientVaultStorage(null);
    delete process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
  });

  test("shows Restored previous revision and persists undo", async () => {
    await act(async () => {
      root.render(createElement(AgentEditAuditPanel));
    });
    await flushEffects();

    const text = mountTarget.textContent ?? "";
    expect(text).toContain("ideas/smoke.md");
    expect(text).not.toContain(AGENT_EDIT_UNDO_RESTORED_MESSAGE);
    // Legacy readiness regex would already match the path on this page.
    expect(/restored|undone|No agent edits|ideas\/smoke/i.test(text)).toBe(
      true,
    );

    const button = Array.from(mountTarget.querySelectorAll("button")).find(
      (el) => el.textContent?.includes("Undo (restore previous)"),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeTruthy();

    await act(async () => {
      button!.click();
    });
    await flushEffects();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").toContain(
      AGENT_EDIT_UNDO_RESTORED_MESSAGE,
    );
    expect(
      mountTarget.querySelector('[data-testid="agent-edit-undo-restored"]'),
    ).toBeTruthy();
    expect(await storage.read(TEST_USER_ID, NOTE_PATH)).toBe(BEFORE_BODY);
  });

  test("with E2E undo delay, old readiness passes while restore is still in flight", async () => {
    process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS = "150";

    await act(async () => {
      root.render(createElement(AgentEditAuditPanel));
    });
    await flushEffects();

    const button = Array.from(mountTarget.querySelectorAll("button")).find(
      (el) => el.textContent?.includes("Undo (restore previous)"),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeTruthy();

    await act(async () => {
      button!.click();
    });
    await flushEffects();

    // Simulate the old e2e sequence mid-flight: legacy wait matches path,
    // completion signal is absent, note body not yet restored.
    const mid = mountTarget.textContent ?? "";
    expect(/restored|undone|No agent edits|ideas\/smoke/i.test(mid)).toBe(true);
    expect(mid).toContain(AGENT_EDIT_UNDO_RESTORING_MESSAGE);
    expect(mid).not.toContain(AGENT_EDIT_UNDO_RESTORED_MESSAGE);
    expect(await storage.read(TEST_USER_ID, NOTE_PATH)).toBe(AFTER_BODY);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    await flushEffects();

    expect(mountTarget.textContent ?? "").toContain(
      AGENT_EDIT_UNDO_RESTORED_MESSAGE,
    );
    expect(await storage.read(TEST_USER_ID, NOTE_PATH)).toBe(BEFORE_BODY);
  });
});
