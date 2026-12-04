import { and, asc, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { chatMessages, chatThreads } from "@/db/schema";
import type {
  ChatMessageInput,
  ChatMessageRecord,
  ChatStorage,
  ChatThreadRecord,
} from "@/types/chat";
import { ChatPersistenceUnavailableError } from "./errors";
import { previewFromContent } from "./preview";

type DbResolver = typeof getDb;

/** PostgreSQL-backed chat storage (default production implementation). */
export class DatabaseChatStorage implements ChatStorage {
  constructor(private readonly resolveDb: DbResolver = getDb) {}

  private async requireDb() {
    const db = await this.resolveDb();
    if (!db) {
      throw new ChatPersistenceUnavailableError();
    }
    return db;
  }

  async listThreads(userId: string): Promise<ChatThreadRecord[]> {
    const db = await this.requireDb();
    const rows = await db
      .select({
        id: chatThreads.id,
        title: chatThreads.title,
        preview: chatThreads.preview,
        updatedAt: chatThreads.updatedAt,
        createdAt: chatThreads.createdAt,
      })
      .from(chatThreads)
      .where(eq(chatThreads.userId, userId))
      .orderBy(desc(chatThreads.updatedAt));

    return rows.map((row) => ({
      ...row,
      updatedAt: row.updatedAt ?? new Date(),
      createdAt: row.createdAt ?? new Date(),
    }));
  }

  async createThread(
    userId: string,
    threadId: string,
    title = "New chat",
  ): Promise<{ id: string; title: string }> {
    const db = await this.requireDb();
    const resolvedTitle = title || "New chat";
    await db
      .insert(chatThreads)
      .values({
        id: threadId,
        userId,
        title: resolvedTitle,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();

    return { id: threadId, title: resolvedTitle };
  }

  async ensureThread(userId: string, threadId: string): Promise<void> {
    const db = await this.requireDb();
    await db
      .insert(chatThreads)
      .values({
        id: threadId,
        userId,
        title: "New chat",
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  async updateThreadTitle(
    userId: string,
    threadId: string,
    title: string,
  ): Promise<void> {
    const db = await this.requireDb();
    await db
      .update(chatThreads)
      .set({ title: title || "New chat", updatedAt: new Date() })
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
  }

  async updateThreadPreview(
    userId: string,
    threadId: string,
    preview: string | null,
  ): Promise<void> {
    const db = await this.requireDb();
    await db
      .update(chatThreads)
      .set({
        preview: preview || undefined,
        updatedAt: new Date(),
      })
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
  }

  async deleteThread(userId: string, threadId: string): Promise<void> {
    const db = await this.requireDb();
    await db
      .delete(chatMessages)
      .where(
        and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId)),
      );
    await db
      .delete(chatThreads)
      .where(and(eq(chatThreads.userId, userId), eq(chatThreads.id, threadId)));
  }

  async listMessages(
    userId: string,
    threadId: string,
    limit = 300,
  ): Promise<ChatMessageRecord[]> {
    const db = await this.requireDb();
    const rows = await db
      .select({
        id: chatMessages.id,
        messageUuid: chatMessages.messageUuid,
        threadId: chatMessages.threadId,
        role: chatMessages.role,
        content: chatMessages.content,
        parts: chatMessages.parts,
        createdAt: chatMessages.createdAt,
      })
      .from(chatMessages)
      .where(
        and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId)),
      )
      .orderBy(asc(chatMessages.createdAt))
      .limit(limit);

    return rows.map((row) => ({
      ...row,
      createdAt: row.createdAt ?? new Date(),
    }));
  }

  async upsertMessages(
    userId: string,
    threadId: string,
    messages: ChatMessageInput[],
  ): Promise<string> {
    const db = await this.requireDb();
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

      await db
        .insert(chatMessages)
        .values({
          userId,
          threadId,
          messageUuid: String(msg.messageUuid),
          role: msg.role,
          content: msg.content,
          parts: partsValue,
          createdAt: msg.createdAt ? new Date(msg.createdAt) : new Date(),
        })
        .onConflictDoUpdate({
          target: [
            chatMessages.userId,
            chatMessages.threadId,
            chatMessages.messageUuid,
          ],
          set: {
            role: msg.role,
            content: msg.content,
            parts: partsValue,
            createdAt: chatMessages.createdAt,
          },
        });
      latestPreview = previewFromContent(msg.content);
    }

    await db
      .update(chatThreads)
      .set({
        preview: latestPreview || undefined,
        updatedAt: new Date(),
      })
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));

    return latestPreview;
  }

  async clearThreadMessages(userId: string, threadId: string): Promise<void> {
    const db = await this.requireDb();
    await db
      .delete(chatMessages)
      .where(
        and(eq(chatMessages.userId, userId), eq(chatMessages.threadId, threadId)),
      );
    await db
      .update(chatThreads)
      .set({ preview: null, updatedAt: new Date() })
      .where(and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId)));
  }
}