/**
 * Lifecycle acceptance: interrupted hosted V1→V2 migration must resume through
 * the ordinary production unlock lifecycle — not by calling upgradeV1EnvelopesToV2
 * twice directly.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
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
    const cleanupInterrupted = ensureV1V2MigrationLifecycle(userId);
    await waitForPhase((phase) => phase === "partial" || phase === "error");
    cleanupInterrupted();

    const interrupted = readV1V2MigrationRuntimeSnapshot();
    expect(interrupted.progress?.complete).not.toBe(true);
    expect(interrupted.progress?.remainingV1 ?? 1).toBeGreaterThan(0);
    expect((await countV1EnvelopesAtRest(hostedStorage, userId)).total).toBeGreaterThan(0);

    // Destroy the application session (lock + tear down singleton).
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

    const cleanupResume = ensureV1V2MigrationLifecycle(userId);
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
});
