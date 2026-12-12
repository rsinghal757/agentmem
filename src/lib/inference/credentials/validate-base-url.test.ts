import { describe, expect, test } from "bun:test";
import { validatePublicHttpsUrl } from "./validate-base-url";

describe("validatePublicHttpsUrl SSRF guards", () => {
  const reject = [
    "http://169.254.169.254",
    "http://127.0.0.1",
    "https://10.0.0.1",
    "https://localhost",
    "https://[::1]",
    "https://[::ffff:127.0.0.1]",
    "file:///etc/passwd",
    "ftp://api.openai.com",
    "https://user:pass@api.openai.com/v1",
    "https://metadata.google.internal/computeMetadata/v1",
    "https://192.168.1.1/v1",
    "https://172.16.0.5/v1",
    "https://100.64.0.1/v1",
    "https://0.0.0.0/v1",
    "https://foo.localhost/v1",
    "https://printer.local/v1",
    "https://svc.internal/v1",
  ];

  for (const url of reject) {
    test(`rejects ${url}`, () => {
      const result = validatePublicHttpsUrl(url);
      expect(result.ok).toBe(false);
    });
  }

  const accept = [
    "https://api.openai.com/v1",
    "https://llm.chutes.ai/v1",
    "https://openrouter.ai/api/v1",
  ];

  for (const url of accept) {
    test(`accepts ${url}`, () => {
      const result = validatePublicHttpsUrl(url);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.href.startsWith("https://")).toBe(true);
      }
    });
  }
});
