import { describe, expect, test } from "bun:test";
import {
  chatPersistenceScopeId,
  usesLocalChatPersistence,
} from "./chat-persistence-scope";

describe("chat persistence scope", () => {
  test("local mode uses on-device persistence", () => {
    expect(usesLocalChatPersistence("local")).toBe(true);
    expect(usesLocalChatPersistence("hosted")).toBe(false);
  });

  test("durable scope ignores lock epoch / vaultCacheKey", () => {
    expect(chatPersistenceScopeId("u1", "local")).toBe(
      chatPersistenceScopeId("u1", "local"),
    );
    expect(chatPersistenceScopeId("u1", "local")).not.toBe(
      chatPersistenceScopeId("u1", "hosted"),
    );
    expect(chatPersistenceScopeId("u1", "local")).not.toBe(
      chatPersistenceScopeId("u2", "local"),
    );
  });
});
