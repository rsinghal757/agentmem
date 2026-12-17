/**
 * P2-1: integrity-error guards must refuse V1→V2 completion when a V1 envelope
 * is corrupt/undecryptable. Covers note-migration, at-rest runner, and lifecycle.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "crypto";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { base64ToBytes } from "@/lib/crypto/base64";
import { VAULT_NOTE_ENVELOPE_PREFIX, setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import {
  countV1EnvelopesAtRest,
  upgradeV1EnvelopesToV2,
} from "@/lib/crypto/note-migration";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
} from "@/lib/crypto/note-envelope";
import {
  VaultKeySession,
  getVaultKeySession,
  resetVaultKeySessionForTests,
  type UnlockedVaultSession,
} from "@/lib/crypto/vault-session";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import type { VaultStorage } from "@/types/vault";
import * as upgradeAtRest from "./upgrade-v1-envelopes-at-rest";
import {
  readNoteCipherSchemaVersionForUser,
  runUpgradeV1EnvelopesToV2AtRest,
} from "./upgrade-v1-envelopes-at-rest";
import {
  readV1V2MigrationRuntimeSnapshot,
  resetV1V2MigrationRuntimeForTests,
  resumeV1V2MigrationIfNeeded,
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

/** Tamper AEAD ciphertext so decrypt fails while peek still reports v1. */
function corruptV1Envelope(envelope: string): string {
  expect(peekEnvelopeCipherVersion(envelope)).toBe(1);
  const json = JSON.parse(
    new TextDecoder().decode(base64ToBytes(envelope.slice(VAULT_NOTE_ENVELOPE_PREFIX.length))),
  ) as { v: number; ctB64: string };
  expect(json.v).toBe(1);
  const ct = base64ToBytes(json.ctB64);
  ct[ct.length - 1]! ^= 0xff;
  json.ctB64 = Buffer.from(ct).toString("base64");
  const corrupted = `${VAULT_NOTE_ENVELOPE_PREFIX}${Buffer.from(JSON.stringify(json)).toString("base64")}`;
  expect(peekEnvelopeCipherVersion(corrupted)).toBe(1);
  return corrupted;
}

/**
 * After the upgrade head-scan `list` call, hide remaining V1 from subsequent
 * counts / revision scans. Lets integrity `errors > 0` coexist with
 * `dataComplete: true` so the errors-only clauses are uniquely observable.
 */
function hideV1AfterHeadScan(inner: InMemoryVaultStorage): VaultStorage {
  let listCalls = 0;
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === "list") {
        return async (userId: string, directory: string, recursive: boolean) => {
          listCalls += 1;
          if (listCalls >= 3) return [];
          return target.list(userId, directory, recursive);
        };
      }
      if (prop === "listAllRevisionsForUser") {
        return async (userId: string) => {
          if (listCalls >= 3) return [];
          return target.listAllRevisionsForUser(userId);
        };
      }
      if (prop === "listNoteHeads") {
        return async (userId: string) => {
          if (listCalls >= 3) return [];
          return target.listNoteHeads(userId);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? (value as Function).bind(target) : value;
    },
  }) as VaultStorage;
}

async function writeV1Placeholder(params: {
  storage: InMemoryVaultStorage;
  unlocked: UnlockedVaultSession;
  userId: string;
  path: string;
  plaintext: string;
}): Promise<{ noteId: string; revisionId: string; placeholder: string }> {
  const placeholder = await encryptNoteContent({
    vaultKey: params.unlocked.vaultKey,
    keyId: params.unlocked.keyId,
    userId: params.userId,
    path: params.path,
    plaintext: params.plaintext,
  });
  expect(peekEnvelopeCipherVersion(placeholder)).toBe(1);
  await params.storage.write(params.userId, params.path, placeholder);
  const head = await params.storage.getNoteHead(params.userId, params.path);
  expect(head?.currentRevisionId).toBeTruthy();
  return {
    noteId: head!.noteId,
    revisionId: head!.currentRevisionId!,
    placeholder,
  };
}

describe("V1→V2 integrity-error guards (corrupt envelope)", () => {
  const passphrase = "integrity-guard-passphrase";
  let userId: string;
  let localStorage: InMemoryVaultStorage;
  let hostedStorage: InMemoryVaultStorage;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    resetV1V2MigrationRuntimeForTests();
    stopV1V2MigrationLifecycle();
    await resetAccountScopeForTests();
    resetVaultKeySessionForTests(null);

    userId = `v1v2-integrity-${randomUUID()}`;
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

  test("corrupt head: upgrade layer reports errors, refuses complete/schema flip, preserves corrupt, upgrades siblings", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const goodPath = "notes/good.md";
    const badPath = "notes/bad-head.md";

    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: goodPath,
      plaintext: "good-body",
    });
    const bad = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: badPath,
      plaintext: "bad-body",
    });

    const corrupt = corruptV1Envelope(bad.placeholder);
    const cas = await hostedStorage.compareAndSetNoteContent(
      userId,
      badPath,
      bad.placeholder,
      corrupt,
    );
    expect(cas).toBe("written");
    // Tip revision stays valid V1 so only the head is the corrupt record under test.
    const tip = await hostedStorage.getRevision(userId, bad.revisionId);
    expect(tip?.markdown).toBe(bad.placeholder);
    expect(peekEnvelopeCipherVersion((await hostedStorage.read(userId, badPath))!)).toBe(1);

    let schemaFlipped = false;
    const progress = await upgradeV1EnvelopesToV2({
      storage: hostedStorage,
      userId,
      session: unlocked,
      flipEncryptionSchemaToV2: () => {
        schemaFlipped = true;
      },
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.complete).toBe(false);
    expect(progress.dataComplete).toBe(false);
    expect(progress.remainingV1).toBeGreaterThan(0);
    expect(schemaFlipped).toBe(false);

    const corruptAfter = await hostedStorage.read(userId, badPath);
    expect(corruptAfter).toBe(corrupt);
    expect(peekEnvelopeCipherVersion(corruptAfter!)).toBe(1);

    const goodRaw = await hostedStorage.read(userId, goodPath);
    expect(peekEnvelopeCipherVersion(goodRaw!)).toBe(2);
    const goodHead = await hostedStorage.getNoteHead(userId, goodPath);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: goodPath,
        envelope: goodRaw!,
        noteId: goodHead!.noteId,
        revisionId: goodHead!.currentRevisionId!,
      }),
    ).toBe("good-body");

    // Tip of the bad note still upgrades; only the corrupted head remains V1.
    const tipAfter = await hostedStorage.getRevision(userId, bad.revisionId);
    expect(peekEnvelopeCipherVersion(tipAfter!.markdown!)).toBe(2);
    expect((await countV1EnvelopesAtRest(hostedStorage, userId)).heads).toBe(1);
  });

  test("corrupt historical revision: upgrade layer reports errors, refuses complete/schema flip, preserves corrupt, upgrades tip", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const path = "notes/history.md";
    const siblingPath = "notes/sibling.md";

    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: siblingPath,
      plaintext: "sibling-body",
    });

    const first = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path,
      plaintext: "hist-body",
    });
    const second = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path,
      plaintext: "tip-body",
    });
    expect(second.revisionId).not.toBe(first.revisionId);

    const hist = await hostedStorage.getRevision(userId, first.revisionId);
    expect(hist?.markdown).toBeTruthy();
    const corrupt = corruptV1Envelope(hist!.markdown!);
    const cas = await hostedStorage.compareAndSetRevisionMarkdown(
      userId,
      first.revisionId,
      hist!.markdown!,
      corrupt,
    );
    expect(cas).toBe("written");

    let schemaFlipped = false;
    const progress = await upgradeV1EnvelopesToV2({
      storage: hostedStorage,
      userId,
      session: unlocked,
      flipEncryptionSchemaToV2: () => {
        schemaFlipped = true;
      },
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.complete).toBe(false);
    expect(progress.dataComplete).toBe(false);
    expect(progress.remainingV1).toBeGreaterThan(0);
    expect(schemaFlipped).toBe(false);

    const histAfter = await hostedStorage.getRevision(userId, first.revisionId);
    expect(histAfter?.markdown).toBe(corrupt);
    expect(peekEnvelopeCipherVersion(histAfter!.markdown!)).toBe(1);

    const tipAfter = await hostedStorage.getRevision(userId, second.revisionId);
    expect(peekEnvelopeCipherVersion(tipAfter!.markdown!)).toBe(2);
    const headRaw = await hostedStorage.read(userId, path);
    expect(peekEnvelopeCipherVersion(headRaw!)).toBe(2);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path,
        envelope: headRaw!,
        noteId: second.noteId,
        revisionId: second.revisionId,
      }),
    ).toBe("tip-body");

    const siblingRaw = await hostedStorage.read(userId, siblingPath);
    expect(peekEnvelopeCipherVersion(siblingRaw!)).toBe(2);
    expect(isEncryptedNoteEnvelope(siblingRaw!)).toBe(true);
  });

  test("corrupt head: at-rest runner keeps complete:false and does not flip note-cipher-schema", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const badPath = "notes/at-rest-bad.md";
    const goodPath = "notes/at-rest-good.md";

    await writeV1Placeholder({
      storage: localStorage,
      unlocked,
      userId,
      path: goodPath,
      plaintext: "ok",
    });
    const bad = await writeV1Placeholder({
      storage: localStorage,
      unlocked,
      userId,
      path: badPath,
      plaintext: "nope",
    });
    const corrupt = corruptV1Envelope(bad.placeholder);
    expect(
      await localStorage.compareAndSetNoteContent(userId, badPath, bad.placeholder, corrupt),
    ).toBe("written");

    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);

    const progress = await runUpgradeV1EnvelopesToV2AtRest(userId, {
      hostedEncryptionEnabled: false,
      localStorageForTests: localStorage,
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.complete).toBe(false);
    expect(progress.dataComplete).toBe(false);
    expect(progress.remainingV1).toBeGreaterThan(0);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    expect(await localStorage.read(userId, badPath)).toBe(corrupt);
    expect(peekEnvelopeCipherVersion((await localStorage.read(userId, goodPath))!)).toBe(2);
  });

  test("corrupt historical revision: at-rest runner keeps complete:false and does not flip note-cipher-schema", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const path = "notes/at-rest-hist.md";

    const first = await writeV1Placeholder({
      storage: localStorage,
      unlocked,
      userId,
      path,
      plaintext: "old",
    });
    await writeV1Placeholder({
      storage: localStorage,
      unlocked,
      userId,
      path,
      plaintext: "new",
    });
    const hist = await localStorage.getRevision(userId, first.revisionId);
    const corrupt = corruptV1Envelope(hist!.markdown!);
    expect(
      await localStorage.compareAndSetRevisionMarkdown(
        userId,
        first.revisionId,
        hist!.markdown!,
        corrupt,
      ),
    ).toBe("written");

    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);

    const progress = await runUpgradeV1EnvelopesToV2AtRest(userId, {
      hostedEncryptionEnabled: false,
      localStorageForTests: localStorage,
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.complete).toBe(false);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    expect((await localStorage.getRevision(userId, first.revisionId))?.markdown).toBe(corrupt);
    expect(peekEnvelopeCipherVersion((await localStorage.read(userId, path))!)).toBe(2);
  });

  test("corrupt head: lifecycle ends in recoverable phase:error with complete:false and no schema flip", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const badPath = "notes/life-bad.md";
    const goodPath = "notes/life-good.md";

    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: goodPath,
      plaintext: "life-good",
    });
    const bad = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: badPath,
      plaintext: "life-bad",
    });
    const corrupt = corruptV1Envelope(bad.placeholder);
    expect(
      await hostedStorage.compareAndSetNoteContent(userId, badPath, bad.placeholder, corrupt),
    ).toBe("written");

    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);

    const snap = await resumeV1V2MigrationIfNeeded(userId);
    expect(snap.phase).toBe("error");
    expect(snap.error).toMatch(/^v1_v2_upgrade_integrity_errors:\d+$/);
    expect(snap.progress?.complete).toBe(false);
    expect(snap.progress?.errors).toBeGreaterThan(0);
    expect(snap.progress?.remainingV1).toBeGreaterThan(0);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    expect(await hostedStorage.read(userId, badPath)).toBe(corrupt);
    expect(peekEnvelopeCipherVersion((await hostedStorage.read(userId, goodPath))!)).toBe(2);

    const live = readV1V2MigrationRuntimeSnapshot();
    expect(live.phase).toBe("error");
    expect(live.phase).not.toBe("complete");
    // Recoverable: resume can be attempted again without being stuck in checking/running.
    expect(live.phase === "checking" || live.phase === "running").toBe(false);

    const retried = await resumeV1V2MigrationIfNeeded(userId);
    expect(retried.phase).toBe("error");
    expect(retried.error).toMatch(/^v1_v2_upgrade_integrity_errors:\d+$/);
    expect(await hostedStorage.read(userId, badPath)).toBe(corrupt);
  });

  test("corrupt historical revision: lifecycle ends in recoverable phase:error with complete:false and no schema flip", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const path = "notes/life-hist.md";

    const first = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path,
      plaintext: "hist",
    });
    await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path,
      plaintext: "tip",
    });
    const hist = await hostedStorage.getRevision(userId, first.revisionId);
    const corrupt = corruptV1Envelope(hist!.markdown!);
    expect(
      await hostedStorage.compareAndSetRevisionMarkdown(
        userId,
        first.revisionId,
        hist!.markdown!,
        corrupt,
      ),
    ).toBe("written");

    const snap = await resumeV1V2MigrationIfNeeded(userId);
    expect(snap.phase).toBe("error");
    expect(snap.error).toMatch(/^v1_v2_upgrade_integrity_errors:\d+$/);
    expect(snap.progress?.complete).toBe(false);
    expect(snap.progress?.errors).toBeGreaterThan(0);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    expect((await hostedStorage.getRevision(userId, first.revisionId))?.markdown).toBe(corrupt);
    expect(peekEnvelopeCipherVersion((await hostedStorage.read(userId, path))!)).toBe(2);
  });

  test("note-migration errors===0 guard: dataComplete with integrity errors still refuses complete/schema flip", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const badPath = "notes/errors-only-upgrade.md";
    const bad = await writeV1Placeholder({
      storage: hostedStorage,
      unlocked,
      userId,
      path: badPath,
      plaintext: "still-here",
    });
    const corrupt = corruptV1Envelope(bad.placeholder);
    expect(
      await hostedStorage.compareAndSetNoteAndRevision(
        userId,
        badPath,
        bad.revisionId,
        bad.placeholder,
        corrupt,
      ),
    ).toEqual({ status: "written" });

    const masked = hideV1AfterHeadScan(hostedStorage);
    let schemaFlipped = false;
    const progress = await upgradeV1EnvelopesToV2({
      storage: masked,
      userId,
      session: unlocked,
      flipEncryptionSchemaToV2: () => {
        schemaFlipped = true;
      },
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.dataComplete).toBe(true);
    expect(progress.remainingV1).toBe(0);
    expect(progress.complete).toBe(false);
    expect(schemaFlipped).toBe(false);
    expect(await hostedStorage.read(userId, badPath)).toBe(corrupt);
  });

  test("at-rest errors>0 guard: dataComplete with integrity errors still refuses complete/schema flip", async () => {
    const unlocked = getVaultKeySession().requireUnlocked();
    const badPath = "notes/errors-only-at-rest.md";
    const bad = await writeV1Placeholder({
      storage: localStorage,
      unlocked,
      userId,
      path: badPath,
      plaintext: "keep-me",
    });
    const corrupt = corruptV1Envelope(bad.placeholder);
    expect(
      await localStorage.compareAndSetNoteAndRevision(
        userId,
        badPath,
        bad.revisionId,
        bad.placeholder,
        corrupt,
      ),
    ).toEqual({ status: "written" });

    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    const progress = await runUpgradeV1EnvelopesToV2AtRest(userId, {
      hostedEncryptionEnabled: false,
      localStorageForTests: hideV1AfterHeadScan(localStorage),
    });

    expect(progress.errors).toBeGreaterThan(0);
    expect(progress.dataComplete).toBe(true);
    expect(progress.remainingV1).toBe(0);
    expect(progress.complete).toBe(false);
    expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    expect(await localStorage.read(userId, badPath)).toBe(corrupt);
  });

  test("lifecycle errors===0 complete-gate: mocked complete+errors refuses phase:complete", async () => {
    const spy = spyOn(upgradeAtRest, "runUpgradeV1EnvelopesToV2AtRest").mockResolvedValue({
      upgraded: 0,
      skipped: 0,
      errors: 2,
      conflicts: 0,
      remainingV1: 0,
      dataComplete: true,
      complete: true,
    });

    try {
      const snap = await resumeV1V2MigrationIfNeeded(userId);
      expect(snap.phase).toBe("error");
      expect(snap.error).toBe("v1_v2_upgrade_integrity_errors:2");
      expect(snap.progress?.complete).toBe(false);
      expect(snap.progress?.errors).toBe(2);
      expect(readNoteCipherSchemaVersionForUser(userId)).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
