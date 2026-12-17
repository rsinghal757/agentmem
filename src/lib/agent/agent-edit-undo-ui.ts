/**
 * Shared undo UI strings / test-only delay for AgentEditAuditPanel.
 *
 * The acceptance e2e must wait on AGENT_EDIT_UNDO_RESTORED_MESSAGE after Undo —
 * a prior wait matched `ideas/smoke` already on the settings page and raced
 * page.goto against the in-flight void undo handler.
 */

/** Visible after undoAgentEdit resolves successfully. */
export const AGENT_EDIT_UNDO_RESTORED_MESSAGE =
  "Restored previous revision.";

/** In-progress label while undo is running. */
export const AGENT_EDIT_UNDO_RESTORING_MESSAGE = "Restoring…";

/**
 * Test-only delay before undo persistence.
 * Inert unless `NEXT_PUBLIC_E2E_UNDO_DELAY_MS` is a positive number
 * (same gating style as `NEXT_PUBLIC_E2E_HARDENING_V1V2`).
 */
export async function e2eAgentEditUndoDelay(): Promise<void> {
  const raw = process.env.NEXT_PUBLIC_E2E_UNDO_DELAY_MS;
  if (!raw) {
    return;
  }
  const ms = Number(raw);
  if (!Number.isFinite(ms) || ms <= 0) {
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, ms));
}
