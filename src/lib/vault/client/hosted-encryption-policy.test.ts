import { describe, expect, test } from "bun:test";
import {
  fetchHostedEncryptionPolicy,
  hostedPolicyOutOfSync,
  syncHostedEncryptionPolicy,
} from "./hosted-encryption-policy";

describe("hosted encryption policy client", () => {
  test("detects local/server mismatch", () => {
    expect(hostedPolicyOutOfSync(true, { atRestEncryptionEnabled: false })).toBe(true);
    expect(hostedPolicyOutOfSync(true, { atRestEncryptionEnabled: true })).toBe(false);
    expect(hostedPolicyOutOfSync(false, { atRestEncryptionEnabled: false })).toBe(false);
  });

  test("syncHostedEncryptionPolicy surfaces http failures", async () => {
    const result = await syncHostedEncryptionPolicy(true, async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: "database_unavailable" }),
    }) as Response);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("http");
      expect(result.status).toBe(503);
      expect(result.message).toContain("database_unavailable");
    }
  });

  test("syncHostedEncryptionPolicy succeeds on 2xx with persisted flag", async () => {
    const result = await syncHostedEncryptionPolicy(true, async () => ({
      ok: true,
      status: 200,
      json: async () => ({ atRestEncryptionEnabled: true }),
    }) as Response);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.atRestEncryptionEnabled).toBe(true);
    }
  });

  test("syncHostedEncryptionPolicy reports unsynced when body omits enabled flag", async () => {
    const result = await syncHostedEncryptionPolicy(true, async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, atRestEncryptionEnabled: false }),
    }) as Response);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("http");
    }
  });

  test("fetchHostedEncryptionPolicy maps ok payload", async () => {
    const result = await fetchHostedEncryptionPolicy(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ atRestEncryptionEnabled: true }),
    }) as Response);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state.atRestEncryptionEnabled).toBe(true);
    }
  });
});