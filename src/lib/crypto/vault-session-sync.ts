import { getVaultKeySession } from "./vault-session";
import {
  adoptVaultLockEpochFromPeerStorage,
  bumpVaultLockEpochFromPeerTab,
  refreshVaultLockEpochConsumers,
  syncVaultLockEpochFromStorage,
} from "./vault-session-lock";

export const VAULT_SESSION_SYNC_STORAGE_KEY = "0xmem.vault.session-sync";

function newSyncMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const LOCAL_VAULT_TAB_ID = newSyncMessageId();

export type VaultSessionSyncMessage =
  | { v: 1; id: string; tabId: string; type: "lock"; at: number }
  | { v: 1; id: string; tabId: string; type: "unlocked"; at: number }
  | { v: 1; id: string; tabId: string; type: "rotation_started"; at: number }
  | { v: 1; id: string; tabId: string; type: "rotation_completed"; at: number }
  | { v: 1; id: string; tabId: string; type: "rotation_cancelled"; at: number }
  | { v: 1; id: string; tabId: string; type: "passphrase_changed"; at: number }
  | { v: 1; id: string; tabId: string; type: "encryption_enabled"; at: number }
  | { v: 1; id: string; tabId: string; type: "encryption_disabled"; at: number };

let applyingPeerSessionSync = false;
const appliedSyncMessageIds = new Set<string>();
const MAX_APPLIED_SYNC_IDS = 64;

export function isApplyingPeerVaultSessionSync(): boolean {
  return applyingPeerSessionSync;
}

export function broadcastVaultSessionSync(
  message: Omit<VaultSessionSyncMessage, "v" | "at" | "id" | "tabId">,
): void {
  if (applyingPeerSessionSync) return;
  if (typeof globalThis.localStorage === "undefined") return;
  const payload: VaultSessionSyncMessage = {
    v: 1,
    id: newSyncMessageId(),
    tabId: LOCAL_VAULT_TAB_ID,
    ...message,
    at: Date.now(),
  } as VaultSessionSyncMessage;
  globalThis.localStorage.setItem(VAULT_SESSION_SYNC_STORAGE_KEY, JSON.stringify(payload));
}

function parseVaultSessionSyncMessage(raw: string | null): VaultSessionSyncMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VaultSessionSyncMessage;
    if (parsed.v !== 1 || typeof parsed.id !== "string" || typeof parsed.tabId !== "string") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function rememberAppliedSyncMessage(id: string): void {
  appliedSyncMessageIds.add(id);
  if (appliedSyncMessageIds.size > MAX_APPLIED_SYNC_IDS) {
    const oldest = appliedSyncMessageIds.values().next().value;
    if (oldest) appliedSyncMessageIds.delete(oldest);
  }
}

function shouldSkipVaultSessionSyncMessage(message: VaultSessionSyncMessage): boolean {
  if (message.tabId === LOCAL_VAULT_TAB_ID) return true;
  if (appliedSyncMessageIds.has(message.id)) return true;
  return false;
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
  if (shouldSkipVaultSessionSyncMessage(message)) return;
  rememberAppliedSyncMessage(message.id);

  applyingPeerSessionSync = true;
  try {
    const session = getVaultKeySession();
    switch (message.type) {
      case "lock":
        session.lockFromPeerTab();
        advanceEpochAfterPeerSync();
        break;
      case "unlocked":
        // Peer unlock does not change this tab's session or decrypted caches — skip lock-epoch remount.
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
  adoptVaultLockEpochFromPeerStorage();
}

export function resetVaultSessionSyncForTests(): void {
  applyingPeerSessionSync = false;
  appliedSyncMessageIds.clear();
}