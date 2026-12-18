/**
 * Hosted vault routes must reject unauthenticated and guest-ID-only callers.
 * Clerk / gated acceptance identities remain allowed.
 *
 * These assertions must FAIL on ea943ca (accountless guest header was accepted).
 *
 * Auth is re-mocked with real hosted rules in this file so suite-wide
 * `mock.module("@/lib/auth")` from other vault route tests cannot weaken the gate.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import {
  ACCOUNTLESS_USER_HEADER,
} from "@/lib/identity/accountless-shared";
import { ACCEPTANCE_USER_HEADER } from "@/lib/acceptance/acceptance-mode";
import { resetAcceptanceE2EBootstrapForTests } from "@/lib/acceptance/bootstrap";
import { setIdentityProvider } from "@/lib/identity/identity";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";

let headerStore = new Headers();

async function resolveTestUserId(): Promise<string | null> {
  // Mirror production provider selection for accountless + gated acceptance.
  const { ensureAcceptanceE2EBootstrapped } = await import(
    "@/lib/acceptance/bootstrap"
  );
  const { getIdentityProvider } = await import("@/lib/identity/identity");
  ensureAcceptanceE2EBootstrapped();
  return getIdentityProvider().resolveUserId();
}

async function resolveHostedTestUserId(): Promise<string | null> {
  const userId = await resolveTestUserId();
  if (!userId) return null;
  if (userId.startsWith(LOCAL_GUEST_USER_ID_PREFIX)) return null;
  return userId;
}

mock.module("next/headers", () => ({
  headers: async () => headerStore,
}));

// Controllable auth mock with the real hosted gate (overrides other vault test mocks).
mock.module("@/lib/auth", () => ({
  requireUserId: resolveTestUserId,
  requireHostedUserId: resolveHostedTestUserId,
}));

const files = await import("./files/route");
const search = await import("./search/route");
const graph = await import("./graph/route");
const backlinks = await import("./backlinks/route");
const recent = await import("./recent/route");
const revisions = await import("./revisions/route");
const revisionsAll = await import("./revisions/all/route");
const purgePlaintext = await import("./revisions/purge-plaintext/route");
const encryption = await import("./encryption/route");
const encryptionUnsealed = await import("./encryption/unsealed/route");
const casNote = await import("./encryption/cas/note/route");
const casRevision = await import("./encryption/cas/revision/route");
const casHead = await import("./encryption/cas/head/route");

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

type RouteCall = {
  name: string;
  kind: "read" | "write";
  invoke: () => Promise<Response>;
};

function allHostedRouteCalls(): RouteCall[] {
  const envelope = fakeEnvelope();
  return [
    {
      name: "GET /api/vault/files",
      kind: "read",
      invoke: () => files.GET(new Request("http://localhost/api/vault/files")),
    },
    {
      name: "POST /api/vault/files (read)",
      kind: "read",
      invoke: () =>
        files.POST(
          new Request("http://localhost/api/vault/files", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path: "note.md" }),
          }),
        ),
    },
    {
      name: "PUT /api/vault/files",
      kind: "write",
      invoke: () =>
        files.PUT(
          new Request("http://localhost/api/vault/files", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path: "note.md", content: "# hi" }),
          }),
        ),
    },
    {
      name: "DELETE /api/vault/files",
      kind: "write",
      invoke: () =>
        files.DELETE(
          new Request("http://localhost/api/vault/files", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ path: "note.md" }),
          }),
        ),
    },
    {
      name: "GET /api/vault/search",
      kind: "read",
      invoke: () =>
        search.GET(new Request("http://localhost/api/vault/search?q=hi")),
    },
    {
      name: "GET /api/vault/graph",
      kind: "read",
      invoke: () => graph.GET(),
    },
    {
      name: "GET /api/vault/backlinks",
      kind: "read",
      invoke: () =>
        backlinks.GET(
          new NextRequest("http://localhost/api/vault/backlinks?path=note.md"),
        ),
    },
    {
      name: "GET /api/vault/recent",
      kind: "read",
      invoke: () =>
        recent.GET(new Request("http://localhost/api/vault/recent")),
    },
    {
      name: "GET /api/vault/revisions",
      kind: "read",
      invoke: () =>
        revisions.GET(
          new Request("http://localhost/api/vault/revisions?noteId=n1"),
        ),
    },
    {
      name: "POST /api/vault/revisions",
      kind: "write",
      invoke: () =>
        revisions.POST(
          new Request("http://localhost/api/vault/revisions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ revisionId: "r1" }),
          }),
        ),
    },
    {
      name: "GET /api/vault/revisions/all",
      kind: "read",
      invoke: () => revisionsAll.GET(),
    },
    {
      name: "POST /api/vault/revisions/purge-plaintext",
      kind: "write",
      invoke: () =>
        purgePlaintext.POST(
          new Request("http://localhost/api/vault/revisions/purge-plaintext", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ confirm: true }),
          }),
        ),
    },
    {
      name: "GET /api/vault/encryption",
      kind: "read",
      invoke: () => encryption.GET(),
    },
    {
      name: "PUT /api/vault/encryption",
      kind: "write",
      invoke: () =>
        encryption.PUT(
          new Request("http://localhost/api/vault/encryption", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ atRestEncryptionEnabled: true }),
          }),
        ),
    },
    {
      name: "GET /api/vault/encryption/unsealed",
      kind: "read",
      invoke: () => encryptionUnsealed.GET(),
    },
    {
      name: "PUT /api/vault/encryption/cas/note",
      kind: "write",
      invoke: () =>
        casNote.PUT(
          new Request("http://localhost/api/vault/encryption/cas/note", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              path: "note.md",
              expectedContent: envelope,
              nextContent: envelope,
            }),
          }),
        ),
    },
    {
      name: "PUT /api/vault/encryption/cas/revision",
      kind: "write",
      invoke: () =>
        casRevision.PUT(
          new Request("http://localhost/api/vault/encryption/cas/revision", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              revisionId: "r1",
              expectedMarkdown: envelope,
              nextMarkdown: envelope,
            }),
          }),
        ),
    },
    {
      name: "PUT /api/vault/encryption/cas/head",
      kind: "write",
      invoke: () =>
        casHead.PUT(
          new Request("http://localhost/api/vault/encryption/cas/head", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              path: "note.md",
              revisionId: "r1",
              expectedContent: envelope,
              nextContent: envelope,
            }),
          }),
        ),
    },
  ];
}

function listVaultRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listVaultRouteFiles(full));
      continue;
    }
    if (name === "route.ts") out.push(full);
  }
  return out;
}

async function expectUnauthorized(response: Response, routeName: string) {
  expect(response.status, routeName).toBe(401);
  const body = (await response.json()) as {
    error?: string;
    files?: unknown;
    notes?: unknown;
  };
  expect(body.error, routeName).toBe("Unauthorized");
  expect(body.files, routeName).toBeUndefined();
  expect(body.notes, routeName).toBeUndefined();
}

describe("hosted vault auth: reject unauthenticated + guest-ID-only", () => {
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
    // Re-assert auth mock each test (other files may overwrite mock.module).
    mock.module("@/lib/auth", () => ({
      requireUserId: resolveTestUserId,
      requireHostedUserId: resolveHostedTestUserId,
    }));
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

  test("every vault route.ts uses requireHostedUserId (not requireUserId)", () => {
    const routeFiles = listVaultRouteFiles(join(import.meta.dir));
    expect(routeFiles.length).toBeGreaterThanOrEqual(13);
    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8");
      expect(src.includes("requireHostedUserId"), file).toBe(true);
      expect(src.includes("requireUserId"), file).toBe(false);
    }
  });

  test("unauthenticated requests are rejected (401) for every hosted route read and write", async () => {
    for (const route of allHostedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(response, `${route.kind} ${route.name}`);
    }
  });

  test("guest-ID-only requests are rejected (401) for every hosted route read and write", async () => {
    headerStore = new Headers();
    headerStore.set(ACCOUNTLESS_USER_HEADER, "local-guest:forged-or-guessable");

    for (const route of allHostedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(
        response,
        `guest ${route.kind} ${route.name}`,
      );
    }
  });

  test("gated acceptance identity is still authorized for hosted read and write", async () => {
    process.env.ACCEPTANCE_E2E = "1";
    headerStore = new Headers();
    headerStore.set(ACCEPTANCE_USER_HEADER, "acceptance:e2e-hosted-user");

    const getEnc = await encryption.GET();
    // Auth must pass; storage may 200 with defaults or depend on DB — never 401.
    expect(getEnc.status).not.toBe(401);
    expect(getEnc.status).not.toBe(403);

    const putEnc = await encryption.PUT(
      new Request("http://localhost/api/vault/encryption", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ atRestEncryptionEnabled: true }),
      }),
    );
    expect(putEnc.status).not.toBe(401);
    expect(putEnc.status).not.toBe(403);

    const getFiles = await files.GET(
      new Request("http://localhost/api/vault/files"),
    );
    expect(getFiles.status).not.toBe(401);
    expect(getFiles.status).not.toBe(403);
  });
});
