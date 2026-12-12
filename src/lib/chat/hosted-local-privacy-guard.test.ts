import { describe, expect, test } from "bun:test";
import {
  LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR,
  shouldRejectHostedChatPersistence,
} from "./hosted-local-privacy-guard";

describe("hosted local privacy guard", () => {
  test("rejects local vault mode chat persistence to hosted APIs", () => {
    expect(shouldRejectHostedChatPersistence("local")).toBe(true);
    expect(shouldRejectHostedChatPersistence("hosted")).toBe(false);
    expect(shouldRejectHostedChatPersistence(null)).toBe(false);
    expect(LOCAL_CHAT_HOSTED_PERSISTENCE_ERROR.error).toBe("LOCAL_CHAT_ONLY");
  });
});
