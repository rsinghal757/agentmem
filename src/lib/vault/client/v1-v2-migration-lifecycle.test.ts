/**
 * Lifecycle acceptance: interrupted hosted V1→V2 migration must resume through
 * the ordinary production unlock lifecycle — not by calling upgradeV1EnvelopesToV2
 * twice directly.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { LOCAL_GUEST_USER_ID_PREFIX } from "@/lib/account/local-guest-identity";
import { countV1EnvelopesAtRest } from "@/lib/crypto/note-migration";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "@/lib/crypto/note-envelope";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import {
  VaultKeySession,
  getVaultKeySession,
  resetVaultKeySessionForTests,
  type UnlockedVaultSession,
} from "@/lib/crypto/vault-session";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import type { VaultStorage } from "@/types/vault";
import { readNoteCipherSchemaVersionForUser } from "./upgrade-v1-envelopes-at-rest";
import {
  ensureV1V2MigrationLifecycle,
  readV1V2MigrationRuntimeSnapshot,
  resetV1V2MigrationRuntimeForTests,
  resumeV1V2MigrationIfNeeded,
  setV1V2MigrationInterruptAfterForTests,
  setV1V2MigrationStorageForTests,
  stopV1V2MigrationLifecycle,
} from "./v1-v2-migration-lifecycle";

/** Count real hosted policy GETs (lifecycle must not call this for local-guest). */
function installHostedEncryptionPolicyFetchProbe(status = 401): {
  callCount: () => number;
  restore: () => void;
} {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/api/vault/encryption")) {
      calls += 1;
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  return {
    callCount: () => calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

function memoryDriver() {
  const store = new Map<string, string>();
  return {
    driver: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
}

async function writeV1Placeholder(params: {
  storage: InMemoryVaultStorage;
  unlocked: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
}): Promise<void> {
  const placeholder = await encryptNoteContent({
    vaultKey: params.unlocked.vaultKey,
    keyId: params.unlocked.keyId,
    userId: params.userId,
    path: params.path,
    plaintext: params.plaintext,
  });
  expect(peekEnvelopeCipherVersion(placeholder)).toBe(1);
  await params.storage.write(params.userId, params.path, placeholder);
}

async function waitForPhase(
  predicate: (phase: string) => boolean,
  timeoutMs = 5_000,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const snap = readV1V2MigrationRuntimeSnapshot();
    if (predicate(snap.phase)) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  const snap = readV1V2MigrationRuntimeSnapshot();
  throw new Error(`timeout waiting for migration phase (last=${snap.phase} err=${snap.error})`);
}

/**
 * Same gates + entry as {@link V1V2MigrationLifecycleHost}:
 * active account + encryption enabled + unlocked → ensureV1V2MigrationLifecycle(userId).
 */
function kickLifecycleLikeMountedHost(userId: string): () => void {
  const session = getVaultKeySession();
  expect(getActiveAccountUserId()).toBe(userId);
  expect(session.isEncryptionEnabled()).toBe(true);
  expect(session.isUnlocked()).toBe(true);
  return ensureV1V2MigrationLifecycle(userId);
}

/** Hosted storage whose list throws after policy succeeds (scan-time failure). */
function failingHostedListStorage(): VaultStorage {
  const inner = new InMemoryVaultStorage();
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "list") {
        return async () => {
          throw new Error("hosted_list_failed");
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as VaultStorage;
}

describe("hosted V1→V2 production lifecycle resume", () => {
  const passphrase = "lifecycle-v1v2-passphrase";
  let userId: string;
  let localStorage: InMemoryVaultStorage;
  let hostedStorage: InMemoryVaultStorage;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    resetV1V2MigrationRuntimeForTests();
    stopV1V2MigrationLifecycle();
    await resetAccountScopeForTests();
    resetVaultKeySessionForTests(null);

    userId = `v1v2-life-${randomUUID()}`;
    const baseDriver = memoryDriver();
    setAccountScopeStorageForTests(baseDriver.driver);
    await bindAccountScope({ userId, rememberedUserId: userId });

    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase,
      acknowledgedLockout: true,
    });

    localStorage = new InMemoryVaultStorage();
    hostedStorage = new InMemoryVaultStorage();
    setV1V2MigrationStorageForTests({
      localStorage,
      hostedStorage,
      hostedEncryptionEnabled: true,
    });
  });

  afterEach(async () => {
    stopV1V2MigrationLifecycle();
    resetV1V2MigrationRuntimeForTests();
    resetVaultKeySessionForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
  });

  test("production host mounts ensureV1V2MigrationLifecycle behind unlock gates", () => {
    const hostSrc = readFileSync(
      path.join(import.meta.dir, "../../../components/workspace/V1V2MigrationLifecycleHost.tsx"),
      "utf8",
    );
    expect(hostSrc).toContain("ensureV1V2MigrationLifecycle(accountUserId)");
    expect(hostSrc).toContain("isEncryptionEnabled()");
    expect(hostSrc).toContain("useVaultSessionUnlocked");
    expect(hostSrc).toContain("useVaultLockEpoch");
    expect(hostSrc).toContain("getActiveAccountUserId");

    const workspaceSrc = readFileSync(
      path.join(import.meta.dir, "../../../components/workspace/WorkspaceShell.tsx"),
      "utf8",
    );
    const offlineSrc = readFileSync(
      path.join(import.meta.dir, "../../../components/workspace/OfflineWorkspaceShell.tsx"),
      "utf8",
    );
    expect(workspaceSrc).toContain("<V1V2MigrationLifecycleHost />");
    expect(workspaceSrc).toContain("<V1V2MigrationE2EHooksHost />");
    expect(offlineSrc).toContain("<V1V2MigrationLifecycleHost />");
    expect(offlineSrc).toContain("<V1V2MigrationE2EHooksHost />");
  });

  test("hosted scan failure publishes recoverable error instead of stuck checking", async () => {
    setV1V2MigrationStorageForTests({
      localStorage,
      hostedStorage: failingHostedListStorage(),
      hostedEncryptionEnabled: true,
    });

    // Must resolve (not reject) so Settings can leave checking/running and enable Resume.
    const snap = await resumeV1V2MigrationIfNeeded(userId);
    expect(snap.phase).toBe("error");
    expect(snap.phase).not.toBe("checking");
    expect(snap.error).toContain("hosted_list_failed");
    expect(snap.progress?.complete).not.toBe(true);

    const live = readV1V2MigrationRuntimeSnapshot();
    expect(live.phase).toBe("error");
    // Same gates Settings uses to enable the Resume button.
    expect(live.phase === "checking" || live.phase === "running").toBe(false);

    const retried = await resumeV1V2MigrationIfNeeded(userId);
    expect(retried.phase).toBe("error");
    expect(retried.error).toContain("hosted_list_failed");
  });

  test("interrupt → destroy session → unlock lifecycle resumes to complete V2", async () => {
    const session = getVaultKeySession();
    const unlocked = session.requireUnlocked();

    for (const name of ["a.md", "b.md", "c.md"]) {
      await writeV1Placeholder({
        storage: hostedStorage,
        unlocked,
        userId,
        path: `notes/${name}`,
        plaintext: `body-${name}`,
      });
      await writeV1Placeholder({
        storage: hostedStorage,
        unlocked,
        userId,
        path: `notes/${name}`,
        plaintext: `hist-${name}`,
      });
    }

    expect((await countV1EnvelopesAtRest(hostedStorage, userId)).total).toBeGreaterThan(0);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);

    // Interrupt after first successful upgrade — simulates mid-flight crash.
    setV1V2MigrationInterruptAfterForTests(1);
    const cleanupInterrupted = kickLifecycleLikeMountedHost(userId);
    await waitForPhase((phase) => phase === "partial" || phase === "error");
    cleanupInterrupted();

    const interrupted = readV1V2MigrationRuntimeSnapshot();
    expect(interrupted.progress?.complete).not.toBe(true);
    expect(interrupted.progress?.remainingV1 ?? 1).toBeGreaterThan(0);
    expect((await countV1EnvelopesAtRest(hostedStorage, userId)).total).toBeGreaterThan(0);

    // Destroy the application vault session (lock + tear down singleton).
    // Not a browser page reload — recreates the in-memory session the host watches.
    setV1V2MigrationInterruptAfterForTests(null);
    session.lock();
    resetVaultKeySessionForTests(null);
    stopV1V2MigrationLifecycle();
    resetV1V2MigrationRuntimeForTests();
    setV1V2MigrationStorageForTests({
      localStorage,
      hostedStorage,
      hostedEncryptionEnabled: true,
    });

    // Fresh application session + ordinary unlock (same path VaultUnlockPanel uses).
    const fresh = new VaultKeySession(getAccountScopedStorageDriver(userId)!);
    resetVaultKeySessionForTests(fresh);
    await fresh.unlock(passphrase);
    expect(fresh.isUnlocked()).toBe(true);

    // Drive resume exactly as V1V2MigrationLifecycleHost does after unlock.
    const cleanupResume = kickLifecycleLikeMountedHost(userId);
    await waitForPhase((phase) => phase === "complete");
    cleanupResume();

    const resumed = readV1V2MigrationRuntimeSnapshot();
    expect(resumed.phase).toBe("complete");
    expect(resumed.progress?.complete).toBe(true);
    expect(resumed.progress?.remainingV1).toBe(0);
    expect(resumed.progress?.errors).toBe(0);
    expect((await countV1EnvelopesAtRest(hostedStorage, userId)).total).toBe(0);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(2);

    const liveUnlocked = fresh.requireUnlocked();
    for (const name of ["a.md", "b.md", "c.md"]) {
      const path = `notes/${name}`;
      const raw = await hostedStorage.read(userId, path);
      expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
      expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
      const head = await hostedStorage.getNoteHead(userId, path);
      expect(head?.noteId).toBeTruthy();
      expect(head?.currentRevisionId).toBeTruthy();
      const plaintext = await decryptNoteContent({
        vaultKey: liveUnlocked.vaultKey,
        userId,
        path,
        envelope: raw!,
        noteId: head!.noteId,
        revisionId: head!.currentRevisionId!,
      });
      expect(plaintext).toBe(`hist-${name}`);

      const revisions = await hostedStorage.listRevisions(userId, head!.noteId);
      expect(revisions.length).toBeGreaterThanOrEqual(2);
      for (const revision of revisions) {
        expect(revision.markdown).toBeTruthy();
        expect(peekEnvelopeCipherVersion(revision.markdown!)).toBe(2);
        expect(
          await decryptNoteContent({
            vaultKey: liveUnlocked.vaultKey,
            userId,
            path: revision.path,
            envelope: revision.markdown!,
            noteId: revision.noteId,
            revisionId: revision.revisionId,
          }),
        ).toBeTruthy();
      }
    }
  });

  test("idempotent second lifecycle kick after complete does not re-encrypt", async () => {
    const session = getVaultKeySession();
    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked: session.requireUnlocked(),
      userId,
      path: "notes/once.md",
      plaintext: "once",
    });

    const first = await resumeV1V2MigrationIfNeeded(userId);
    expect(first.phase).toBe("complete");
    const rawAfterFirst = await hostedStorage.read(userId, "notes/once.md");
    expect(peekEnvelopeCipherVersion(rawAfterFirst!)).toBe(2);

    const second = await resumeV1V2MigrationIfNeeded(userId);
    expect(second.phase).toBe("complete");
    expect(second.progress?.upgraded ?? 0).toBe(0);
    expect(await hostedStorage.read(userId, "notes/once.md")).toBe(rawAfterFirst);
  });

  test("locked vault skips migration without marking complete", async () => {
    const session = getVaultKeySession();
    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked: session.requireUnlocked(),
      userId,
      path: "notes/locked.md",
      plaintext: "locked",
    });
    session.lock();

    const snap = await resumeV1V2MigrationIfNeeded(userId);
    expect(snap.phase).toBe("skipped");
    expect(snap.skipReason).toBe("vault_locked");
    expect(snap.progress?.complete).not.toBe(true);
    expect(peekEnvelopeCipherVersion((await hostedStorage.read(userId, "notes/locked.md"))!)).toBe(
      1,
    );
  });

  test("authenticated user: hosted policy fetch failure yields policyUnknown (partial)", async () => {
    // Drive the real fetch path (no hostedEncryptionEnabled test override).
    setV1V2MigrationStorageForTests({
      localStorage,
      hostedStorage,
    });
    const probe = installHostedEncryptionPolicyFetchProbe(401);
    try {
      await writeV1Placeholder({
        storage: localStorage,
        unlocked: getVaultKeySession().requireUnlocked(),
        userId,
        path: "notes/auth-policy.md",
        plaintext: "auth-policy",
      });

      const snap = await resumeV1V2MigrationIfNeeded(userId);
      expect(probe.callCount()).toBeGreaterThan(0);
      expect(snap.phase).toBe("partial");
      expect(snap.progress?.complete).not.toBe(true);
      expect(snap.error).toMatch(/Unauthorized|hosted_encryption_policy/i);
      // Schema must not flip while hosted policy is unknown.
      expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    } finally {
      probe.restore();
    }
  });
});

describe("local-guest V1→V2 lifecycle (hosted policy skip)", () => {
  const passphrase = "local-guest-v1v2-passphrase";
  let userId: string;
  let localStorage: InMemoryVaultStorage;
  let hostedStorage: InMemoryVaultStorage;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    resetV1V2MigrationRuntimeForTests();
    stopV1V2MigrationLifecycle();
    await resetAccountScopeForTests();
    resetVaultKeySessionForTests(null);

    userId = `${LOCAL_GUEST_USER_ID_PREFIX}v1v2-${randomUUID()}`;
    const baseDriver = memoryDriver();
    setAccountScopeStorageForTests(baseDriver.driver);
    await bindAccountScope({ userId, rememberedUserId: userId });

    const scoped = getAccountScopedStorageDriver(userId)!;
    const session = new VaultKeySession(scoped);
    resetVaultKeySessionForTests(session);
    await session.enableEncryption({
      passphrase,
      acknowledgedLockout: true,
    });

    localStorage = new InMemoryVaultStorage();
    hostedStorage = new InMemoryVaultStorage();
    // No hostedEncryptionEnabled override — must exercise resolveHostedEncryptionEnabled.
    setV1V2MigrationStorageForTests({
      localStorage,
      hostedStorage,
    });
  });

  afterEach(async () => {
    stopV1V2MigrationLifecycle();
    resetV1V2MigrationRuntimeForTests();
    resetVaultKeySessionForTests(null);
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
  });

  test("encrypted local-guest completes local V1→V2 without hosted policy fetch", async () => {
    /**
     * REPRO / regression: on 61634b4, resolveHostedEncryptionEnabled fetched
     * /api/vault/encryption, got 401, set policyUnknown, and left migration
     * permanently partial (flipSchemaOnComplete=false). Guest local-first must
     * complete with schema v2 and zero hosted policy fetches.
     */
    const probe = installHostedEncryptionPolicyFetchProbe(401);
    try {
      const session = getVaultKeySession();
      await writeV1Placeholder({
        storage: localStorage,
        unlocked: session.requireUnlocked(),
        userId,
        path: "notes/guest-local.md",
        plaintext: "guest-local-v1",
      });
      expect((await countV1EnvelopesAtRest(localStorage, userId)).total).toBeGreaterThan(0);
      expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);

      const snap = await resumeV1V2MigrationIfNeeded(userId);
      expect(probe.callCount()).toBe(0);
      expect(snap.phase).toBe("complete");
      expect(snap.progress?.complete).toBe(true);
      expect(snap.progress?.remainingV1).toBe(0);
      expect(snap.progress?.errors).toBe(0);
      expect(snap.error).toBeNull();
      expect(readNoteCipherSchemaVersionForUser(userId)).toBe(2);

      const raw = await localStorage.read(userId, "notes/guest-local.md");
      expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
    } finally {
      probe.restore();
    }
  });
});
