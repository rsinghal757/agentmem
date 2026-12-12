import { describe, expect, it } from "bun:test";
import {
  buildAgentChatInstanceId,
  isSupersededChatGeneration,
  routingTargetsMatch,
  shouldApplyMountedChatCallback,
  shouldRecreateAiSdkChatInstance,
  userIdFromVaultCacheKey,
  validateChatRequestRouting,
} from "./agent-chat-routing";
import { buildChatTransportRequestBody } from "./agent-chat-request";
import type { UIMessage } from "ai";

function userMessage(text: string): UIMessage {
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  };
}

describe("P0-3 reproduction: stale AI SDK chat instance on vault/user/thread switch", () => {
  it("REPRO fixed: omitting useChat id keeps stale transport; composite id remounts", () => {
    // Historical bug: AgentDock called useChat({ transport }) with no `id`.
    // @ai-sdk/react only recreates Chat when `id` is provided and changes, so a
    // vault switch left the prior DefaultChatTransport (stale vault/user/thread).
    const chatIdBeforeMissing: string | undefined = undefined;
    const chatIdAfterMissing: string | undefined = undefined;
    expect(
      shouldRecreateAiSdkChatInstance({
        previousChatId: chatIdBeforeMissing,
        nextChatId: chatIdAfterMissing,
      }),
    ).toBe(false);

    let transportTarget = {
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk0",
      threadId: "thread-1",
    };
    const afterVaultSwitch = {
      userId: "user-a",
      vaultCacheKey: "hosted:user-a:lk0",
      threadId: "thread-1",
    };

    const chatIdBefore = buildAgentChatInstanceId(
      transportTarget.vaultCacheKey,
      transportTarget.threadId,
    );
    const chatIdAfter = buildAgentChatInstanceId(
      afterVaultSwitch.vaultCacheKey,
      afterVaultSwitch.threadId,
    );
    const recreated = shouldRecreateAiSdkChatInstance({
      previousChatId: chatIdBefore,
      nextChatId: chatIdAfter,
    });
    expect(recreated).toBe(true);
    if (recreated) {
      transportTarget = afterVaultSwitch;
    }
    expect(transportTarget.vaultCacheKey).toBe(afterVaultSwitch.vaultCacheKey);
  });

  it("reinitializes when composite chat id tracks vault, user, and thread", () => {
    const before = {
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk0",
      threadId: "thread-1",
    };
    const afterVault = {
      ...before,
      vaultCacheKey: "hosted:user-a:lk0",
    };
    const afterUser = {
      userId: "user-b",
      vaultCacheKey: "local:user-b:lk0",
      threadId: "thread-1",
    };
    const afterThread = {
      ...before,
      threadId: "thread-2",
    };

    expect(
      shouldRecreateAiSdkChatInstance({
        previousChatId: buildAgentChatInstanceId(
          before.vaultCacheKey,
          before.threadId,
        ),
        nextChatId: buildAgentChatInstanceId(
          afterVault.vaultCacheKey,
          afterVault.threadId,
        ),
      }),
    ).toBe(true);

    expect(
      shouldRecreateAiSdkChatInstance({
        previousChatId: buildAgentChatInstanceId(
          before.vaultCacheKey,
          before.threadId,
        ),
        nextChatId: buildAgentChatInstanceId(
          afterUser.vaultCacheKey,
          afterUser.threadId,
        ),
      }),
    ).toBe(true);

    expect(
      shouldRecreateAiSdkChatInstance({
        previousChatId: buildAgentChatInstanceId(
          before.vaultCacheKey,
          before.threadId,
        ),
        nextChatId: buildAgentChatInstanceId(
          afterThread.vaultCacheKey,
          afterThread.threadId,
        ),
      }),
    ).toBe(true);

    expect(
      shouldRecreateAiSdkChatInstance({
        previousChatId: buildAgentChatInstanceId(
          before.vaultCacheKey,
          before.threadId,
        ),
        nextChatId: buildAgentChatInstanceId(
          before.vaultCacheKey,
          before.threadId,
        ),
      }),
    ).toBe(false);
  });
});

describe("buildAgentChatInstanceId", () => {
  it("changes when vault cache key or thread changes", () => {
    expect(buildAgentChatInstanceId("local:u1:lk0", "t1")).toBe(
      "local:u1:lk0::t1",
    );
    expect(buildAgentChatInstanceId("local:u1:lk0", "t1")).not.toBe(
      buildAgentChatInstanceId("hosted:u1:lk0", "t1"),
    );
    expect(buildAgentChatInstanceId("local:u1:lk0", "t1")).not.toBe(
      buildAgentChatInstanceId("local:u2:lk0", "t1"),
    );
    expect(buildAgentChatInstanceId("local:u1:lk0", "t1")).not.toBe(
      buildAgentChatInstanceId("local:u1:lk0", "t2"),
    );
    expect(buildAgentChatInstanceId("local:u1:lk1", "t1")).not.toBe(
      buildAgentChatInstanceId("local:u1:lk0", "t1"),
    );
  });
});

describe("outgoing chat request routing fields", () => {
  it("includes active userId, vaultCacheKey, and threadId on every request body", () => {
    const body = buildChatTransportRequestBody({
      outgoingMessages: [userMessage("hello")],
      threadId: "thread-live",
      vaultMode: "local",
      userId: "user-live",
      vaultCacheKey: "local:user-live:lk3",
    });

    expect(body.threadId).toBe("thread-live");
    expect(body.vaultMode).toBe("local");
    expect(body.userId).toBe("user-live");
    expect(body.vaultCacheKey).toBe("local:user-live:lk3");
    expect(body.chatInstanceId).toBe(
      buildAgentChatInstanceId("local:user-live:lk3", "thread-live"),
    );
  });

  it("never freezes a stale closure — body reflects the routing snapshot passed in", () => {
    const stale = buildChatTransportRequestBody({
      outgoingMessages: [userMessage("stale")],
      threadId: "old-thread",
      vaultMode: "local",
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk0",
    });
    const live = buildChatTransportRequestBody({
      outgoingMessages: [userMessage("live")],
      threadId: "new-thread",
      vaultMode: "hosted",
      userId: "user-b",
      vaultCacheKey: "hosted:user-b:lk2",
    });

    expect(stale.userId).not.toBe(live.userId);
    expect(stale.vaultCacheKey).not.toBe(live.vaultCacheKey);
    expect(stale.threadId).not.toBe(live.threadId);
    expect(live.userId).toBe("user-b");
    expect(live.vaultCacheKey).toBe("hosted:user-b:lk2");
    expect(live.threadId).toBe("new-thread");
  });
});

describe("validateChatRequestRouting", () => {
  const base = {
    authenticatedUserId: "user-a",
    claimedUserId: "user-a",
    claimedVaultCacheKey: "local:user-a:lk0",
    claimedThreadId: "thread-1",
    claimedVaultMode: "local" as const,
  };

  it("accepts a request that matches the authenticated session", () => {
    const result = validateChatRequestRouting(base);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.userId).toBe("user-a");
      expect(result.vaultCacheKey).toBe("local:user-a:lk0");
      expect(result.threadId).toBe("thread-1");
      expect(result.vaultMode).toBe("local");
    }
  });

  it("rejects mismatched userId", () => {
    const result = validateChatRequestRouting({
      ...base,
      claimedUserId: "user-other",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toBe("USER_MISMATCH");
    }
  });

  it("rejects vaultCacheKey that belongs to another user", () => {
    const result = validateChatRequestRouting({
      ...base,
      claimedVaultCacheKey: "local:user-other:lk0",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toBe("VAULT_MISMATCH");
    }
  });

  it("rejects vaultMode that disagrees with vaultCacheKey", () => {
    const result = validateChatRequestRouting({
      ...base,
      claimedVaultMode: "hosted",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toBe("VAULT_MODE_MISMATCH");
    }
  });

  it("rejects missing routing fields", () => {
    expect(
      validateChatRequestRouting({
        ...base,
        claimedUserId: undefined,
      }).ok,
    ).toBe(false);
    expect(
      validateChatRequestRouting({
        ...base,
        claimedVaultCacheKey: "",
      }).ok,
    ).toBe(false);
    expect(
      validateChatRequestRouting({
        ...base,
        claimedThreadId: "  ",
      }).ok,
    ).toBe(false);
  });
});

describe("stale in-flight generation / routing guards", () => {
  it("ignores callbacks from a superseded chat generation", () => {
    expect(isSupersededChatGeneration(2, 1)).toBe(true);
    expect(isSupersededChatGeneration(2, 2)).toBe(false);
  });

  it("applies tool callbacks while the mounted session is still active", () => {
    const mounted = {
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk0",
      threadId: "thread-1",
    };
    expect(
      shouldApplyMountedChatCallback({
        sessionActive: true,
        active: mounted,
        mounted,
      }),
    ).toBe(true);
    // Strict Mode cleanup/setup replay restores sessionActive without remounting.
    expect(
      shouldApplyMountedChatCallback({
        sessionActive: true,
        active: mounted,
        mounted,
      }),
    ).toBe(true);
    expect(
      shouldApplyMountedChatCallback({
        sessionActive: false,
        active: mounted,
        mounted,
      }),
    ).toBe(false);
    expect(
      shouldApplyMountedChatCallback({
        sessionActive: true,
        active: { ...mounted, threadId: "thread-2" },
        mounted,
      }),
    ).toBe(false);
  });

  it("detects routing target drift for late tool outputs", () => {
    const active = {
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk1",
      threadId: "thread-2",
    };
    const stale = {
      userId: "user-a",
      vaultCacheKey: "local:user-a:lk0",
      threadId: "thread-1",
    };
    expect(routingTargetsMatch(active, active)).toBe(true);
    expect(routingTargetsMatch(active, stale)).toBe(false);
  });

  it("parses userId out of vaultCacheKey", () => {
    expect(userIdFromVaultCacheKey("local:user-a:lk0")).toBe("user-a");
    expect(userIdFromVaultCacheKey("hosted:user_2abc:lk12")).toBe("user_2abc");
    expect(userIdFromVaultCacheKey("local:signed-out:lk0")).toBeNull();
    expect(userIdFromVaultCacheKey("broken")).toBeNull();
  });
});
