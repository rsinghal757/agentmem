import type {
  ChatMessageInput,
  ChatMessageRecord,
  ChatStorage,
  ChatThreadRecord,
} from "@/types/chat";
import { previewFromContent } from "./preview";

interface MemoryThread {
  id: string;
  userId: string;
  title: string;
  preview: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MemoryMessage {
  id: number;
  userId: string;
  threadId: string;
  messageUuid: string;
  role: string;
  content: string;
  parts: string | null;
  createdAt: Date;
}

/** In-memory chat storage for unit tests and local adapters. */
export class InMemoryChatStorage implements ChatStorage {
  private nextMessageId = 1;
  private readonly threads = new Map<string, MemoryThread>();
  private readonly messages = new Map<string, MemoryMessage>();

  private threadKey(userId: string, threadId: string): string {
    return `${userId}\0${threadId}`;
  }

  private messageKey(userId: string, threadId: string, messageUuid: string): string {
    return `${userId}\0${threadId}\0${messageUuid}`;
  }

  clear(): void {
    this.threads.clear();
    this.messages.clear();
    this.nextMessageId = 1;
  }

  async listThreads(userId: string): Promise<ChatThreadRecord[]> {
    const rows: ChatThreadRecord[] = [];
    for (const thread of this.threads.values()) {
      if (thread.userId !== userId) continue;
      rows.push({
        id: thread.id,
        title: thread.title,
        preview: thread.preview,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      });
    }
    return rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async createThread(
    userId: string,
    threadId: string,
    title = "New chat",
  ): Promise<{ id: string; title: string }> {
    const key = this.threadKey(userId, threadId);
    if (!this.threads.has(key)) {
      const now = new Date();
      this.threads.set(key, {
        id: threadId,
        userId,
        title: title || "New chat",
        preview: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    const thread = this.threads.get(key)!;
    return { id: thread.id, title: thread.title };
  }

  async ensureThread(userId: string, threadId: string): Promise<void> {
    await this.createThread(userId, threadId);
  }

  async updateThreadTitle(
    userId: string,
    threadId: string,
    title: string,
  ): Promise<void> {
    const key = this.threadKey(userId, threadId);
    const thread = this.threads.get(key);
    if (!thread) return;
    thread.title = title || "New chat";
    thread.updatedAt = new Date();
  }

  async updateThreadPreview(
    userId: string,
    threadId: string,
    preview: string | null,
  ): Promise<void> {
    const key = this.threadKey(userId, threadId);
    const thread = this.threads.get(key);
    if (!thread) return;
    thread.preview = preview;
    thread.updatedAt = new Date();
  }

  async deleteThread(userId: string, threadId: string): Promise<void> {
    await this.clearThreadMessages(userId, threadId);
    this.threads.delete(this.threadKey(userId, threadId));
  }

  async listMessages(
    userId: string,
    threadId: string,
    limit = 300,
  ): Promise<ChatMessageRecord[]> {
    const rows: ChatMessageRecord[] = [];
    for (const msg of this.messages.values()) {
      if (msg.userId !== userId || msg.threadId !== threadId) continue;
      rows.push({
        id: msg.id,
        messageUuid: msg.messageUuid,
        threadId: msg.threadId,
        role: msg.role,
        content: msg.content,
        parts: msg.parts,
        createdAt: msg.createdAt,
      });
    }
    return rows
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, limit);
  }

  async upsertMessages(
    userId: string,
    threadId: string,
    messages: ChatMessageInput[],
  ): Promise<string> {
    await this.ensureThread(userId, threadId);
    let latestPreview = "";
    for (const msg of messages) {
      if (!msg.role || !msg.messageUuid || (!msg.content && !msg.parts)) {
        continue;
      }
      const partsValue =
        typeof msg.parts === "string"
          ? msg.parts
          : msg.parts
            ? JSON.stringify(msg.parts)
            : null;
      const key = this.messageKey(userId, threadId, String(msg.messageUuid));
      const existing = this.messages.get(key);
      const createdAt = existing?.createdAt
        ?? (msg.createdAt ? new Date(msg.createdAt) : new Date());
      this.messages.set(key, {
        id: existing?.id ?? this.nextMessageId++,
        userId,
        threadId,
        messageUuid: String(msg.messageUuid),
        role: msg.role,
        content: msg.content,
        parts: partsValue,
        createdAt,
      });
      latestPreview = previewFromContent(msg.content);
    }
    if (latestPreview) {
      await this.updateThreadPreview(userId, threadId, latestPreview);
    }
    const thread = this.threads.get(this.threadKey(userId, threadId));
    if (thread) {
      thread.updatedAt = new Date();
    }
    return latestPreview;
  }

  async clearThreadMessages(userId: string, threadId: string): Promise<void> {
    for (const key of [...this.messages.keys()]) {
      const msg = this.messages.get(key)!;
      if (msg.userId === userId && msg.threadId === threadId) {
        this.messages.delete(key);
      }
    }
    await this.updateThreadPreview(userId, threadId, null);
  }
}