import { NextResponse } from "next/server";
import { requireHostedUserId } from "@/lib/auth";
import { getChatStorage } from "@/lib/chat/storage";
import { isChatPersistenceUnavailable } from "@/lib/chat/errors";
import {
  LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR,
  shouldRejectHostedChatPersistence,
} from "@/lib/chat/hosted-local-privacy-guard";
import { scopeThreadId } from "@/lib/utils";

function rejectLocalHostedPersistence(vaultMode: unknown) {
  if (!shouldRejectHostedChatPersistence(vaultMode)) {
    return null;
  }
  return NextResponse.json(LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR, { status: 403 });
}

export async function GET(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const localReject = rejectLocalHostedPersistence(searchParams.get("vaultMode"));
  if (localReject) {
    return localReject;
  }
  const threadId = scopeThreadId(userId, searchParams.get("threadId"));

  try {
    const storage = getChatStorage();
    await storage.ensureThread(userId, threadId);
    const messages = await storage.listMessages(userId, threadId);
    return NextResponse.json({ messages, threadId });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ messages: [], threadId });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { messages, threadId, vaultMode } = await request.json();
  const localReject = rejectLocalHostedPersistence(vaultMode);
  if (localReject) {
    return localReject;
  }
  const resolvedThreadId = scopeThreadId(userId, threadId);

  if (!Array.isArray(messages)) {
    return NextResponse.json({ error: "Invalid messages" }, { status: 400 });
  }

  try {
    const storage = getChatStorage();
    await storage.ensureThread(userId, resolvedThreadId);
    const normalized = messages
      .filter((msg) => msg.role && msg.messageUuid && (msg.content || msg.parts))
      .map((msg) => ({
        messageUuid: String(msg.messageUuid),
        role: msg.role,
        content: msg.content,
        parts: msg.parts,
        createdAt: msg.createdAt,
      }));
    await storage.upsertMessages(userId, resolvedThreadId, normalized);
    return NextResponse.json({ success: true, threadId: resolvedThreadId });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}

export async function DELETE(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const localReject = rejectLocalHostedPersistence(searchParams.get("vaultMode"));
  if (localReject) {
    return localReject;
  }
  const threadId = scopeThreadId(userId, searchParams.get("threadId"));

  try {
    await getChatStorage().clearThreadMessages(userId, threadId);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId, title, vaultMode } = await request.json();
  const localReject = rejectLocalHostedPersistence(vaultMode);
  if (localReject) {
    return localReject;
  }
  const resolvedThreadId = scopeThreadId(userId, threadId);

  try {
    const storage = getChatStorage();
    await storage.ensureThread(userId, resolvedThreadId);
    await storage.updateThreadTitle(userId, resolvedThreadId, title || "New chat");
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}