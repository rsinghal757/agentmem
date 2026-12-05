export const VAULT_MUTATION_SYNC_STORAGE_KEY = "0xmem.vault.mutation-sync";

function newMutationMessageId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const LOCAL_MUTATION_TAB_ID = newMutationMessageId();

export type VaultMutationSyncMessage = {
  v: 1;
  id: string;
  tabId: string;
  userId: string;
  paths: string[];
  at: number;
};

const appliedMutationIds = new Set<string>();
const MAX_APPLIED_MUTATION_IDS = 128;

export type VaultMutationInvalidationListener = (
  userId: string,
  paths: string[],
) => void;

const mutationListeners = new Set<VaultMutationInvalidationListener>();

export function subscribeVaultMutationInvalidation(
  listener: VaultMutationInvalidationListener,
): () => void {
  mutationListeners.add(listener);
  return () => mutationListeners.delete(listener);
}

function rememberAppliedMutation(id: string): void {
  appliedMutationIds.add(id);
  if (appliedMutationIds.size > MAX_APPLIED_MUTATION_IDS) {
    const oldest = appliedMutationIds.values().next().value;
    if (oldest) appliedMutationIds.delete(oldest);
  }
}

function notifyVaultMutationInvalidation(userId: string, paths: string[]): void {
  for (const listener of mutationListeners) {
    listener(userId, paths);
  }
}

export function broadcastVaultMutationSync(userId: string, paths: string[]): void {
  if (typeof globalThis.localStorage === "undefined") return;
  const normalized = [...new Set(paths.filter(Boolean))];
  if (normalized.length === 0) return;
  const payload: VaultMutationSyncMessage = {
    v: 1,
    id: newMutationMessageId(),
    tabId: LOCAL_MUTATION_TAB_ID,
    userId,
    paths: normalized,
    at: Date.now(),
  };
  globalThis.localStorage.setItem(VAULT_MUTATION_SYNC_STORAGE_KEY, JSON.stringify(payload));
}

export function applyVaultMutationSyncMessage(message: VaultMutationSyncMessage): void {
  if (message.tabId === LOCAL_MUTATION_TAB_ID) return;
  if (appliedMutationIds.has(message.id)) return;
  rememberAppliedMutation(message.id);
  notifyVaultMutationInvalidation(message.userId, message.paths);
}

export function handleVaultMutationSyncStorageValue(raw: string | null): void {
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as VaultMutationSyncMessage;
    if (
      parsed.v !== 1 ||
      typeof parsed.id !== "string" ||
      typeof parsed.tabId !== "string" ||
      typeof parsed.userId !== "string" ||
      !Array.isArray(parsed.paths)
    ) {
      return;
    }
    applyVaultMutationSyncMessage(parsed);
  } catch {
    // ignore malformed peer payloads
  }
}

export function resetVaultMutationSyncForTests(): void {
  appliedMutationIds.clear();
  mutationListeners.clear();
}