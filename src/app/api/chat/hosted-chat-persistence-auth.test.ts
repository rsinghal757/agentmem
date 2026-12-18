/**
 * Hosted chat history/threads must not accept guest-ID-only identity.
 * Local-mode guests use IndexedDB only (client-chat-persistence) and never
 * call these routes.
 *
 * These assertions must FAIL on ea943ca (and on fef1dec before this fix).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { ACCOUNTLESS_USER_HEADER } from "@/lib/identity/accountless-shared";
import { ACCEPTANCE_USER_HEADER } from "@/lib/acceptance/acceptance-mode";
import { resetAcceptanceE2EBootstrapForTests } from "@/lib/acceptance/bootstrap";
import { setIdentityProvider } from "@/lib/identity/identity";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";

const guestId = `${LOCAL_GUEST_USER_ID_PREFIX}chat-persist-probe`;
let headerStore = new Headers();
const chatStorageTouches: string[] = [];

mock.module("next/headers", () => ({
  headers: async () => headerStore,
}));

mock.module("@/lib/chat/storage", () => ({
  getChatStorage: () => ({
    listThreads: async () => {
      chatStorageTouches.push("listThreads");
      return [];
    },
    createThread: async () => {
      chatStorageTouches.push("createThread");
      return { id: "t", title: "New chat" };
    },
    ensureThread: async () => {
      chatStorageTouches.push("ensureThread");
    },
    listMessages: async () => {
      chatStorageTouches.push("listMessages");
      return [];
    },
    upsertMessages: async () => {
      chatStorageTouches.push("upsertMessages");
    },
    clearThreadMessages: async () => {
      chatStorageTouches.push("clearThreadMessages");
    },
    updateThreadTitle: async () => {
      chatStorageTouches.push("updateThreadTitle");
    },
    deleteThread: async () => {
      chatStorageTouches.push("deleteThread");
    },
  }),
}));

const history = await import("./history/route");
const threads = await import("./threads/route");

describe("hosted chat persistence auth: reject guest-ID-only", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const previousSecret = process.env.CLERK_SECRET_KEY;
  const previousAcceptance = process.env.ACCEPTANCE_E2E;

  beforeEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.ACCEPTANCE_E2E;
    headerStore = new Headers();
    chatStorageTouches.length = 0;
    mock.module("next/headers", () => ({
      headers: async () => headerStore,
    }));
  });

  afterEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    if (previousPublishable === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = previousPublishable;
    }
    if (previousSecret === undefined) {
      delete process.env.CLERK_SECRET_KEY;
    } else {
      process.env.CLERK_SECRET_KEY = previousSecret;
    }
    if (previousAcceptance === undefined) {
      delete process.env.ACCEPTANCE_E2E;
    } else {
      process.env.ACCEPTANCE_E2E = previousAcceptance;
    }
  });

  test("guest-ID-only cannot READ hosted threads or history", async () => {
    headerStore.set(ACCOUNTLESS_USER_HEADER, guestId);

    const threadsRes = await threads.GET(
      new Request("http://localhost/api/chat/threads"),
    );
    expect(threadsRes.status).toBe(401);
    expect(chatStorageTouches).toEqual([]);

    const historyRes = await history.GET(
      new Request("http://localhost/api/chat/history?threadId=t1"),
    );
    expect(historyRes.status).toBe(401);
    expect(chatStorageTouches).toEqual([]);
  });

  test("guest-ID-only cannot WRITE hosted threads or history", async () => {
    headerStore.set(ACCOUNTLESS_USER_HEADER, guestId);

    const createRes = await threads.POST(
      new Request("http://localhost/api/chat/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId: "t1", title: "hi" }),
      }),
    );
    expect(createRes.status).toBe(401);
    expect(chatStorageTouches).toEqual([]);

    const saveRes = await history.POST(
      new Request("http://localhost/api/chat/history", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          threadId: "t1",
          messages: [
            {
              messageUuid: "m1",
              role: "user",
              content: "hello",
            },
          ],
        }),
      }),
    );
    expect(saveRes.status).toBe(401);
    expect(chatStorageTouches).toEqual([]);
  });

  test("gated acceptance identity can still read and write hosted chat persistence", async () => {
    process.env.ACCEPTANCE_E2E = "1";
    headerStore.set(ACCEPTANCE_USER_HEADER, "acceptance:chat-persist-ok");

    const threadsRes = await threads.GET(
      new Request("http://localhost/api/chat/threads"),
    );
    expect(threadsRes.status).toBe(200);
    expect(chatStorageTouches).toContain("listThreads");

    chatStorageTouches.length = 0;
    const createRes = await threads.POST(
      new Request("http://localhost/api/chat/threads", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId: "t-acc", title: "ok" }),
      }),
    );
    expect(createRes.status).toBe(200);
    expect(chatStorageTouches).toContain("createThread");
  });
});
