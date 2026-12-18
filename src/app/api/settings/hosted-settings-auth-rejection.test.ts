/**
 * Settings + Nostr identity routes must reject unauthenticated, guest-ID-only,
 * arbitrary, and spoofed acceptance callers — same hosted gate as `/api/vault/*`.
 *
 * These assertions must FAIL on cee5ae0 (routes still used requireUserId).
 *
 * Auth is re-mocked with real hosted rules so suite-wide mock.module pollution
 * cannot weaken the gate.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ACCOUNTLESS_USER_HEADER } from "@/lib/identity/accountless-shared";
import { ACCEPTANCE_USER_HEADER } from "@/lib/acceptance/acceptance-mode";
import { resetAcceptanceE2EBootstrapForTests } from "@/lib/acceptance/bootstrap";
import { setIdentityProvider } from "@/lib/identity/identity";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";

let headerStore = new Headers();

async function resolveTestUserId(): Promise<string | null> {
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

const { InMemoryInferencePreferencesStorage } = await import(
  "@/lib/inference/preferences/memory-storage"
);
const { InMemoryAgentSettingsStorage } = await import(
  "@/lib/agent/permissions/memory-storage"
);
const { MemoryNostrRelaySettingsStorage } = await import(
  "@/lib/identity/nostr-relay-settings-service"
);

/** Reinstall storage + auth mocks so suite-wide mock.module pollution cannot break this file. */
function installSettingsAuthTestMocks() {
  const prefs = new InMemoryInferencePreferencesStorage();
  const agents = new InMemoryAgentSettingsStorage();
  const relays = new MemoryNostrRelaySettingsStorage();

  mock.module("next/headers", () => ({
    headers: async () => headerStore,
  }));
  mock.module("@/lib/auth", () => ({
    requireUserId: resolveTestUserId,
    requireHostedUserId: resolveHostedTestUserId,
  }));
  mock.module("@/lib/inference/preferences/storage", () => ({
    getInferencePreferencesStorage: () => prefs,
    setInferencePreferencesStorage: () => {},
  }));
  mock.module("@/lib/agent/permissions/database-storage", () => ({
    getAgentSettingsStorage: () => agents,
    setAgentSettingsStorage: () => {},
  }));
  mock.module("@/lib/identity/nostr-relay-settings-service", () => ({
    MemoryNostrRelaySettingsStorage,
    getNostrRelaySettingsStorage: () => relays,
    setNostrRelaySettingsStorage: () => {},
    getHostedRelaySettings: (userId: string) => relays.getSettings(userId),
    upsertHostedRelaySettings: (
      userId: string,
      settings: {
        version: 1;
        syncEnabled: boolean;
        relayUrls: string[];
      },
    ) => relays.upsert(userId, settings),
  }));
  // Chat route tests stub registry as `{}`; restore a minimal usable registry.
  mock.module("@/lib/inference/registry", () => ({
    getInferenceRegistry: () => ({
      getDefaultProviderId: () => "openrouter",
      listProviders: () => [],
      listAvailableProviders: () => [],
      getProvider: (providerId?: string) => ({
        id: providerId ?? "openrouter",
        displayName: providerId ?? "openrouter",
        privacyClass: "remote-standard" as const,
        capabilities: { tools: true, streaming: true },
        isAvailable: () => true,
        getDefaultModelId: () => "test-model",
        listModels: async () => [],
        getProviderPrivacy: () => ({
          noteContentLeavesDevice: true,
          retention: "unknown" as const,
          transportSummary: "test",
        }),
        createLanguageModel: (): never => {
          throw new Error("n/a");
        },
      }),
    }),
    setInferenceRegistry: () => {},
  }));
}

installSettingsAuthTestMocks();

const settingsInference = await import("./inference/route");
const settingsPerms = await import("./agent-permissions/route");
const nostrChallenge = await import("../identity/nostr/challenge/route");
const nostrLink = await import("../identity/nostr/link/route");
const nostrStatus = await import("../identity/nostr/status/route");
const nostrDisconnect = await import("../identity/nostr/disconnect/route");
const nostrRelays = await import("../identity/nostr/relays/route");

type RouteCall = {
  name: string;
  kind: "read" | "write";
  invoke: () => Promise<Response>;
};

function allGatedRouteCalls(): RouteCall[] {
  return [
    {
      name: "GET /api/settings/inference",
      kind: "read",
      invoke: () => settingsInference.GET(),
    },
    {
      name: "PUT /api/settings/inference",
      kind: "write",
      invoke: () =>
        settingsInference.PUT(
          new Request("http://localhost/api/settings/inference", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              providerId: "openrouter",
              modelId: "test-model",
              byokMode: true,
              consent: true,
            }),
          }),
        ),
    },
    {
      name: "GET /api/settings/agent-permissions",
      kind: "read",
      invoke: () => settingsPerms.GET(),
    },
    {
      name: "PATCH /api/settings/agent-permissions",
      kind: "write",
      invoke: () =>
        settingsPerms.PATCH(
          new Request("http://localhost/api/settings/agent-permissions", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              policy: { allowUpdate: false },
            }),
          }),
        ),
    },
    {
      name: "POST /api/identity/nostr/challenge",
      kind: "write",
      invoke: () => nostrChallenge.POST(),
    },
    {
      name: "POST /api/identity/nostr/link",
      kind: "write",
      invoke: () =>
        nostrLink.POST(
          new Request("http://localhost/api/identity/nostr/link", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ event: { id: "x", kind: 1, pubkey: "p", created_at: 1, content: "", tags: [], sig: "s" } }),
          }),
        ),
    },
    {
      name: "GET /api/identity/nostr/status",
      kind: "read",
      invoke: () => nostrStatus.GET(),
    },
    {
      name: "POST /api/identity/nostr/disconnect",
      kind: "write",
      invoke: () => nostrDisconnect.POST(),
    },
    {
      name: "GET /api/identity/nostr/relays",
      kind: "read",
      invoke: () => nostrRelays.GET(),
    },
    {
      name: "PUT /api/identity/nostr/relays",
      kind: "write",
      invoke: () =>
        nostrRelays.PUT(
          new Request("http://localhost/api/identity/nostr/relays", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              syncEnabled: true,
              relayUrls: ["wss://relay.example.com"],
            }),
          }),
        ),
    },
  ];
}

function listRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...listRouteFiles(full));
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
    settings?: unknown;
    providerId?: unknown;
    relayUrls?: unknown;
  };
  expect(typeof body.error, routeName).toBe("string");
  expect(body.settings, routeName).toBeUndefined();
  expect(body.providerId, routeName).toBeUndefined();
  expect(body.relayUrls, routeName).toBeUndefined();
}

describe("hosted settings/nostr auth: reject unauthenticated + guest + spoofed", () => {
  const previousPublishable = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const previousSecret = process.env.CLERK_SECRET_KEY;
  const previousAcceptance = process.env.ACCEPTANCE_E2E;
  const previousRailway = process.env.RAILWAY_ENVIRONMENT_NAME;

  beforeEach(() => {
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.ACCEPTANCE_E2E;
    delete process.env.RAILWAY_ENVIRONMENT_NAME;
    headerStore = new Headers();
    installSettingsAuthTestMocks();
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
    if (previousRailway === undefined) {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
    } else {
      process.env.RAILWAY_ENVIRONMENT_NAME = previousRailway;
    }
  });

  test("every settings + nostr route.ts uses requireHostedUserId (not requireUserId)", () => {
    const settingsRoutes = listRouteFiles(join(import.meta.dir));
    const nostrRoutes = listRouteFiles(
      join(import.meta.dir, "../identity/nostr"),
    );
    const routeFiles = [...settingsRoutes, ...nostrRoutes];
    expect(routeFiles.length).toBeGreaterThanOrEqual(7);
    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8");
      expect(src.includes("requireHostedUserId"), file).toBe(true);
      expect(src.includes("requireUserId"), file).toBe(false);
    }
  });

  test("unauthenticated requests are rejected (401) for every gated read and write", async () => {
    for (const route of allGatedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(response, `${route.kind} ${route.name}`);
    }
  });

  test("guest-ID-only requests are rejected (401) for every gated read and write", async () => {
    headerStore = new Headers();
    headerStore.set(ACCOUNTLESS_USER_HEADER, "local-guest:forged-or-guessable");

    for (const route of allGatedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(
        response,
        `guest ${route.kind} ${route.name}`,
      );
    }
  });

  test("arbitrary non-guest IDs are rejected (401) for every gated read and write", async () => {
    for (const bad of ["admin", "user_2abc123", "local-guest:", ""]) {
      headerStore = new Headers();
      headerStore.set(ACCOUNTLESS_USER_HEADER, bad);
      for (const route of allGatedRouteCalls()) {
        const response = await route.invoke();
        await expectUnauthorized(
          response,
          `arbitrary ${bad || "(empty)"} ${route.kind} ${route.name}`,
        );
      }
    }
  });

  test("spoofed x-acceptance-user-id without gated bootstrap is rejected (401)", async () => {
    headerStore = new Headers();
    headerStore.set(ACCEPTANCE_USER_HEADER, "acceptance:spoof");

    for (const route of allGatedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(
        response,
        `spoofed ${route.kind} ${route.name}`,
      );
    }

    // Even with ACCEPTANCE_E2E=1, Railway deploy markers must still reject spoofs.
    process.env.ACCEPTANCE_E2E = "1";
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    resetAcceptanceE2EBootstrapForTests();
    setIdentityProvider(null);
    headerStore = new Headers();
    headerStore.set(ACCEPTANCE_USER_HEADER, "acceptance:spoof");

    for (const route of allGatedRouteCalls()) {
      const response = await route.invoke();
      await expectUnauthorized(
        response,
        `deploy-spoof ${route.kind} ${route.name}`,
      );
    }
  });

  test("gated acceptance identity is still authorized for settings/nostr read and write", async () => {
    process.env.ACCEPTANCE_E2E = "1";
    headerStore = new Headers();
    headerStore.set(ACCEPTANCE_USER_HEADER, "acceptance:e2e-hosted-user");

    const getInf = await settingsInference.GET();
    expect(getInf.status).not.toBe(401);
    expect(getInf.status).not.toBe(403);

    const putInf = await settingsInference.PUT(
      new Request("http://localhost/api/settings/inference", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          providerId: "openrouter",
          modelId: "test-model",
          byokMode: true,
          consent: true,
        }),
      }),
    );
    expect(putInf.status).not.toBe(401);
    expect(putInf.status).not.toBe(403);

    const getPerms = await settingsPerms.GET();
    expect(getPerms.status).not.toBe(401);
    expect(getPerms.status).not.toBe(403);

    const patchPerms = await settingsPerms.PATCH(
      new Request("http://localhost/api/settings/agent-permissions", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          policy: { allowUpdate: false },
        }),
      }),
    );
    expect(patchPerms.status).not.toBe(401);
    expect(patchPerms.status).not.toBe(403);

    const getRelays = await nostrRelays.GET();
    expect(getRelays.status).not.toBe(401);
    expect(getRelays.status).not.toBe(403);

    const putRelays = await nostrRelays.PUT(
      new Request("http://localhost/api/identity/nostr/relays", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          syncEnabled: false,
          relayUrls: [],
        }),
      }),
    );
    expect(putRelays.status).not.toBe(401);
    expect(putRelays.status).not.toBe(403);

    const getStatus = await nostrStatus.GET();
    expect(getStatus.status).not.toBe(401);
    expect(getStatus.status).not.toBe(403);
  });
});
