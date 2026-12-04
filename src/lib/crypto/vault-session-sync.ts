import { getVaultKeySession } from "./vault-session";
import {
  bumpVaultLockEpochFromPeerTab,
  refreshVaultLockEpochConsumers,
  syncVaultLockEpochFromStorage,
} from "./vault-session-lock";

export const VAULT_SESSION_SYNC_STORAGE_KEY = "0xmem.vault.session-sync";

export type VaultSessionSyncMessage =
  | { v: 1; type: "lock"; at: number }
  | { v: 1; type: "unlocked"; at: number }
  | { v: 1; type: "rotation_started"; at: number }
  | { v: 1; type: "rotation_completed"; at: number }
  | { v: 1; type: "rotation_cancelled"; at: number }
  | { v: 1; type: "passphrase_changed"; at: number }
  | { v: 1; type: "encryption_enabled"; at: number }
  | { v: 1; type: "encryption_disabled"; at: number };

let applyingPeerSessionSync = false;

export function isApplyingPeerVaultSessionSync(): boolean {
  return applyingPeerSessionSync;
}

export function broadcastVaultSessionSync(
  message: Omit<VaultSessionSyncMessage, "v" | "at">,
): void {
  if (applyingPeerSessionSync) return;
  if (typeof globalThis.localStorage === "undefined") return;
  const payload: VaultSessionSyncMessage = {
    v: 1,
    ...message,
    at: Date.now(),
  } as VaultSessionSyncMessage;
  globalThis.localStorage.setItem(VAULT_SESSION_SYNC_STORAGE_KEY, JSON.stringify(payload));
}

function parseVaultSessionSyncMessage(raw: string | null): VaultSessionSyncMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VaultSessionSyncMessage;
    if (parsed.v !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

function advanceEpochAfterPeerSync(): number {
  const synced = syncVaultLockEpochFromStorage();
  if (synced !== null) {
    refreshVaultLockEpochConsumers();
    return synced;
  }
  return bumpVaultLockEpochFromPeerTab();
}

/** Apply a cross-tab vault session signal without rebroadcasting lock side-effects. */
export function applyVaultSessionSyncMessage(message: VaultSessionSyncMessage): void {
  applyingPeerSessionSync = true;
  try {
    const session = getVaultKeySession();
    switch (message.type) {
      case "lock":
        session.lockFromPeerTab();
        advanceEpochAfterPeerSync();
        break;
      case "unlocked":
        advanceEpochAfterPeerSync();
        break;
      case "rotation_started":
      case "rotation_completed":
      case "rotation_cancelled":
      case "passphrase_changed":
      case "encryption_enabled":
      case "encryption_disabled":
        session.lockFromPeerTab();
        advanceEpochAfterPeerSync();
        break;
      default: {
        const _exhaustive: never = message;
        void _exhaustive;
      }
    }
  } finally {
    applyingPeerSessionSync = false;
  }
}

export function handleVaultSessionSyncStorageValue(raw: string | null): void {
  const message = parseVaultSessionSyncMessage(raw);
  if (!message) return;
  applyVaultSessionSyncMessage(message);
}

export function handleVaultLockEpochStorageEvent(): void {
  getVaultKeySession().lockFromPeerTab();
  advanceEpochAfterPeerSync();
}

export function resetVaultSessionSyncForTests(): void {
  applyingPeerSessionSync = false;
}