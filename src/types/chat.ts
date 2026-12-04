/** Persisted chat thread (API shape). */
export interface ChatThreadRecord {
  id: string;
  title: string;
  preview: string | null;
  updatedAt: Date;
  createdAt: Date;
}

/** Persisted chat message (API / DB shape). */
export interface ChatMessageRecord {
  id: number;
  messageUuid: string;
  threadId: string;
  role: string;
  content: string;
  parts: string | null;
  createdAt: Date;
}

/** Incoming message batch item from the chat UI. */
export interface ChatMessageInput {
  messageUuid: string;
  role: string;
  content: string;
  parts?: string | unknown;
  createdAt?: Date | string;
}

/** Chat session and message persistence (hosted Postgres or in-memory). */
export interface ChatStorage {
  listThreads(userId: string): Promise<ChatThreadRecord[]>;
  createThread(
    userId: string,
    threadId: string,
    title?: string,
  ): Promise<{ id: string; title: string }>;
  ensureThread(userId: string, threadId: string): Promise<void>;
  updateThreadTitle(userId: string, threadId: string, title: string): Promise<void>;
  updateThreadPreview(
    userId: string,
    threadId: string,
    preview: string | null,
  ): Promise<void>;
  deleteThread(userId: string, threadId: string): Promise<void>;
  listMessages(
    userId: string,
    threadId: string,
    limit?: number,
  ): Promise<ChatMessageRecord[]>;
  upsertMessages(
    userId: string,
    threadId: string,
    messages: ChatMessageInput[],
  ): Promise<string>;
  clearThreadMessages(userId: string, threadId: string): Promise<void>;
}