import type { ChatMessageInput, ChatMessageRecord, ChatThreadRecord } from "@/types/chat";
import type { VaultPersistenceMode } from "@/lib/vault/client/mode";
import {
  chatPersistenceScopeId,
  usesLocalChatPersistence,
} from "./chat-persistence-scope";
import {
  getIndexedDbChatStorage,
  type IndexedDbChatStorage,
} from "./indexeddb-storage";

export type ClientChatThreadSummary = {
  id: string;
  title: string;
  preview: string | null;
  updatedAt?: string;
};

export type ClientChatPersistenceDeps = {
  vaultMode: VaultPersistenceMode;
  userId: string;
  vaultCacheKey: string;
  fetchImpl?: typeof fetch;
  localStorage?: IndexedDbChatStorage;
};

function scopeOf(deps: ClientChatPersistenceDeps): string {
  return chatPersistenceScopeId(deps.userId, deps.vaultCacheKey);
}

function localStore(deps: ClientChatPersistenceDeps): IndexedDbChatStorage {
  return deps.localStorage ?? getIndexedDbChatStorage();
}

function fetchFn(deps: ClientChatPersistenceDeps): typeof fetch {
  return deps.fetchImpl ?? fetch;
}

export async function clientListChatThreads(
  deps: ClientChatPersistenceDeps,
): Promise<ClientChatThreadSummary[]> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    const threads = await localStore(deps).listThreads(scopeOf(deps));
    return threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      preview: thread.preview,
      updatedAt: thread.updatedAt.toISOString(),
    }));
  }

  const res = await fetchFn(deps)("/api/chat/threads");
  const data = (await res.json()) as { threads?: ClientChatThreadSummary[] };
  return data.threads || [];
}

export async function clientCreateChatThread(
  deps: ClientChatPersistenceDeps,
  options: { threadId: string; title?: string },
): Promise<{ id: string; title: string }> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    return localStore(deps).createThread(
      scopeOf(deps),
      options.threadId,
      options.title || "New conversation",
    );
  }

  const res = await fetchFn(deps)("/api/chat/threads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      threadId: options.threadId,
      title: options.title || "New conversation",
    }),
  });
  const data = (await res.json()) as { thread: { id: string; title: string } };
  return data.thread;
}

export async function clientLoadChatMessages(
  deps: ClientChatPersistenceDeps,
  threadId: string,
): Promise<ChatMessageRecord[]> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    const storage = localStore(deps);
    const scope = scopeOf(deps);
    await storage.ensureThread(scope, threadId);
    return storage.listMessages(scope, threadId);
  }

  const res = await fetchFn(deps)(
    `/api/chat/history?threadId=${encodeURIComponent(threadId)}`,
  );
  const data = (await res.json()) as { messages?: ChatMessageRecord[] };
  return data.messages || [];
}

export async function clientSaveChatMessages(
  deps: ClientChatPersistenceDeps,
  threadId: string,
  messages: ChatMessageInput[],
): Promise<void> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    await localStore(deps).upsertMessages(scopeOf(deps), threadId, messages);
    return;
  }

  await fetchFn(deps)("/api/chat/history", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threadId, messages }),
  });
}

export async function clientClearChatMessages(
  deps: ClientChatPersistenceDeps,
  threadId: string,
): Promise<void> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    await localStore(deps).clearThreadMessages(scopeOf(deps), threadId);
    return;
  }

  await fetchFn(deps)(
    `/api/chat/history?threadId=${encodeURIComponent(threadId)}`,
    { method: "DELETE" },
  );
}

export async function clientDeleteChatThread(
  deps: ClientChatPersistenceDeps,
  threadId: string,
): Promise<void> {
  if (usesLocalChatPersistence(deps.vaultMode)) {
    await localStore(deps).deleteThread(scopeOf(deps), threadId);
    return;
  }

  await fetchFn(deps)("/api/chat/threads", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ threadId }),
  });
}

/** Map ChatMessageRecord rows to the persisted history row shape AgentDock expects. */
export function chatRecordsToHistoryRows(
  records: ChatMessageRecord[],
): Array<{
  messageUuid: string;
  role: string;
  content: string;
  parts?: string | null;
}> {
  return records.map((row) => ({
    messageUuid: row.messageUuid,
    role: row.role,
    content: row.content,
    parts: row.parts,
  }));
}

export type { ChatThreadRecord };
