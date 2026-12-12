import { beforeEach, describe, expect, mock, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";

const vault = new InMemoryVaultStorage();
const userId = "cas-route-user";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => userId,
}));

mock.module("@/lib/vault/storage", () => ({
  getVaultStorage: () => vault,
}));

const { PUT: putNoteCas } = await import("./note/route");
const { PUT: putRevisionCas } = await import("./revision/route");

function fakeEnvelope(): string {
  const inner = Buffer.from(
    JSON.stringify({
      v: 2,
      alg: "AES-GCM",
      keyId: "kid",
      noteId: "note",
      revisionId: "rev",
      ivB64: "aXY=",
      ctB64: "Y3Q=",
    }),
  ).toString("base64");
  return `${VAULT_NOTE_ENVELOPE_PREFIX}${inner}`;
}

describe("hosted encryption CAS routes", () => {
  beforeEach(async () => {
    await vault.clear();
  });

  test("PUT note CAS rejects plaintext nextContent", async () => {
    const response = await putNoteCas(
      new Request("http://localhost/api/vault/encryption/cas/note", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "secret.md",
          expectedContent: "old",
          nextContent: "plaintext leak",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("encrypted_envelope_required");
  });

  test("PUT revision CAS rejects plaintext nextMarkdown", async () => {
    const response = await putRevisionCas(
      new Request("http://localhost/api/vault/encryption/cas/revision", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revisionId: "rev-1",
          expectedMarkdown: "old",
          nextMarkdown: "plaintext leak",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("encrypted_envelope_required");
  });

  test("PUT note CAS accepts encrypted envelope nextContent", async () => {
    await vault.write(userId, "seal.md", "plain-old");
    const next = fakeEnvelope();
    const response = await putNoteCas(
      new Request("http://localhost/api/vault/encryption/cas/note", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "seal.md",
          expectedContent: "plain-old",
          nextContent: next,
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).outcome).toBe("written");
  });
});