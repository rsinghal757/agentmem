import { beforeEach, describe, expect, mock, test } from "bun:test";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";

const vault = new InMemoryVaultStorage();
const userId = "cas-route-user";

mock.module("@/lib/auth", () => ({
  requireUserId: async () => userId,
  requireHostedUserId: async () => userId,
}));

mock.module("@/lib/vault/storage", () => ({
  getVaultStorage: () => vault,
}));

const { PUT: putNoteCas } = await import("./note/route");
const { PUT: putRevisionCas } = await import("./revision/route");
const { PUT: putHeadCas } = await import("./head/route");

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

  test("Item 7: PUT head dual-CAS writes note+revision atomically", async () => {
    await vault.write(userId, "dual.md", "placeholder-v1");
    const head = await vault.getNoteHead(userId, "dual.md");
    expect(head?.currentRevisionId).toBeTruthy();
    const next = fakeEnvelope();
    const response = await putHeadCas(
      new Request("http://localhost/api/vault/encryption/cas/head", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "dual.md",
          revisionId: head!.currentRevisionId,
          expectedContent: "placeholder-v1",
          nextContent: next,
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).outcome).toEqual({ status: "written" });
    expect(await vault.read(userId, "dual.md")).toBe(next);
    const revision = await vault.getRevision(userId, head!.currentRevisionId!);
    expect(revision?.markdown).toBe(next);
  });

  test("Item 7: PUT head dual-CAS returns 409 when precondition fails", async () => {
    await vault.write(userId, "race.md", "v2");
    const head = await vault.getNoteHead(userId, "race.md");
    const response = await putHeadCas(
      new Request("http://localhost/api/vault/encryption/cas/head", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "race.md",
          revisionId: head!.currentRevisionId,
          expectedContent: "v1",
          nextContent: fakeEnvelope(),
        }),
      }),
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: string;
      outcome: { status: string };
    };
    expect(body.error).toBe("cas_precondition_failed");
    expect(body.outcome.status).toBe("conflict");
  });
});