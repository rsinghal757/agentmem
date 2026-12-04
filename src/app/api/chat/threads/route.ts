import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getChatStorage } from "@/lib/chat/storage";
import { isChatPersistenceUnavailable } from "@/lib/chat/errors";
import { scopeThreadId } from "@/lib/utils";

export async function GET() {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const threads = await getChatStorage().listThreads(userId);
    return NextResponse.json({ threads });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ threads: [] });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId, title } = await request.json();
  const resolvedThreadId = scopeThreadId(userId, threadId || crypto.randomUUID());

  try {
    const thread = await getChatStorage().createThread(
      userId,
      resolvedThreadId,
      title || "New chat",
    );
    return NextResponse.json({ thread });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}

export async function PATCH(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId, title } = await request.json();
  const resolvedThreadId = scopeThreadId(userId, threadId);

  try {
    await getChatStorage().updateThreadTitle(
      userId,
      resolvedThreadId,
      title || "New chat",
    );
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}

export async function DELETE(request: Request) {
  const userId = await requireUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId } = await request.json();
  const resolvedThreadId = scopeThreadId(userId, threadId);

  try {
    await getChatStorage().deleteThread(userId, resolvedThreadId);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (isChatPersistenceUnavailable(error)) {
      return NextResponse.json({ error: "Database not configured" }, { status: 500 });
    }
    throw error;
  }
}