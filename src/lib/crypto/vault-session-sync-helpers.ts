import type { VaultSessionSyncMessage } from "./vault-session-sync";

/** Build a peer-tab sync payload for tests (foreign tabId). */
export function testVaultSessionSyncMessage(
  type: VaultSessionSyncMessage["type"],
  tabId = "peer-tab-test",
): VaultSessionSyncMessage {
  return {
    v: 1,
    id: `test-sync-${type}-${Date.now()}-${Math.random()}`,
    tabId,
    type,
    at: Date.now(),
  };
}