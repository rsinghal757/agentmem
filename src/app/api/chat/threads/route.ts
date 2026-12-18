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

  const localReject = rejectLocalHostedPersistence(
    new URL(request.url).searchParams.get("vaultMode"),
  );
  if (localReject) {
    return localReject;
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
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId, title, vaultMode } = await request.json();
  const localReject = rejectLocalHostedPersistence(vaultMode);
  if (localReject) {
    return localReject;
  }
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
  const userId = await requireHostedUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { threadId, vaultMode } = await request.json();
  const localReject = rejectLocalHostedPersistence(vaultMode);
  if (localReject) {
    return localReject;
  }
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