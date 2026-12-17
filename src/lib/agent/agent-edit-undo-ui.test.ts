import { describe, expect, test } from "bun:test";
import {
  AGENT_EDIT_UNDO_RESTORED_MESSAGE,
  e2eAgentEditUndoDelay,
} from "./agent-edit-undo-ui";

/**
 * Documents the mvp-15-step step-13 flake: the old readiness wait matched
 * `ideas/smoke` already rendered on /settings/agent, so it never awaited undo.
 */
const LEGACY_UNDO_READINESS =
  /restored|undone|No agent edits|ideas\/smoke/i;

describe("agent edit undo readiness (mvp-15-step flake)", () => {
  test("legacy readiness regex matches ideas/smoke already on the settings page", () => {
    const settingsBeforeUndo =
      "Recent agent edits\nideas/smoke.md\n1 line(s) differ\nUndo (restore previous)";
    expect(LEGACY_UNDO_READINESS.test(settingsBeforeUndo)).toBe(true);
    expect(
      new RegExp(AGENT_EDIT_UNDO_RESTORED_MESSAGE.replace(".", "\\."), "i").test(
        settingsBeforeUndo,
      ),
    ).toBe(false);
  });

  test("fixed readiness only matches after the restored completion signal", () => {
    const settingsBeforeUndo =
      "Recent agent edits\nideas/smoke.md\n1 line(s) differ\nUndo (restore previous)";
    const restoredRe = new RegExp(
      AGENT_EDIT_UNDO_RESTORED_MESSAGE.replace(".", "\\."),
      "i",
    );
    expect(restoredRe.test(settingsBeforeUndo)).toBe(false);
    expect(
      restoredRe.test(`${settingsBeforeUndo}\n${AGENT_EDIT_UNDO_RESTORED_MESSAGE}`),
    ).toBe(true);
  });

  test("e2eAgentEditUndoDelay is inert without NEXT_PUBLIC_E2E_UNDO_DELAY_MS", async () => {
    const prev = process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    delete process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    const started = Date.now();
    await e2eAgentEditUndoDelay();
    expect(Date.now() - started).toBeLessThan(50);
    if (prev === undefined) {
      delete process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    } else {
      process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS = prev;
    }
  });

  test("e2eAgentEditUndoDelay waits when NEXT_PUBLIC_E2E_UNDO_DELAY_MS is set", async () => {
    const prev = process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS = "80";
    const started = Date.now();
    await e2eAgentEditUndoDelay();
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
    if (prev === undefined) {
      delete process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
    } else {
      process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS = prev;
    }
  });
});
