/**
 * P0 concurrency regressions for encrypted guest adoption.
 * These must fail on the pre-fix check-then-write / unconditional rollback baseline.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  decryptNoteContent,
  encryptNoteContent,
  isEncryptedNoteEnvelope,
} from "@/lib/crypto/note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import {
  adoptEncryptedLocalGuestVaultOnSignIn,
  EncryptedGuestAdoptionError,
  setAfterAdoptionDestinationSealHookForTests,
  setBeforeAdoptionImportWriteHookForTests,
  setBeforeAdoptionRollbackPlaintextRestoreHookForTests,
  setBeforeAdoptionRollbackResealHookForTests,
} from "@/lib/account/encrypted-guest-adoption";
import {
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import {
  readRawVaultBlob,
  setBeforePlaintextHeadSealCasHookForTests,
} from "@/lib/crypto/note-migration";
import { resetEncryptedGuestAdoptionGateForTests } from "@/lib/account/guest-adoption-consent";
import { createNoteRevision } from "@/lib/vault/note-revision-engine";
import type { VaultStorage } from "@/types/vault";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

/**
 * Plaintext at rest = stored blob is non-null and NOT an encrypted note envelope
 * (`isEncryptedNoteEnvelope` is false). Readable body text without the envelope
 * prefix counts as plaintext whether it is a note head or a revision record.
 */
async function findPlaintextAtRestInDestinationStore(
  storage: VaultStorage,
  userId: string,
): Promise<{
  heads: Array<{ path: string; preview: string }>;
  revisions: Array<{ revisionId: string; preview: string }>;
  total: number;
}> {
  const heads: Array<{ path: string; preview: string }> = [];
  const revisions: Array<{ revisionId: string; preview: string }> = [];
  const paths = await storage.list(userId, "", true);
  for (const path of paths) {
    const raw = await readRawVaultBlob(storage, userId, path);
    if (raw != null && !isEncryptedNoteEnvelope(raw)) {
      heads.push({ path, preview: raw.slice(0, 80) });
    }
  }
  const listAll = storage as VaultStorage & {
    listAllRevisionsForUser?: (
      uid: string,
    ) => Promise<Array<{ revisionId: string; markdown: string | null }>>;
  };
  if (typeof listAll.listAllRevisionsForUser === "function") {
    for (const row of await listAll.listAllRevisionsForUser(userId)) {
      if (row.markdown != null && !isEncryptedNoteEnvelope(row.markdown)) {
        revisions.push({
          revisionId: row.revisionId,
          preview: row.markdown.slice(0, 80),
        });
      }
    }
  }
  return { heads, revisions, total: heads.length + revisions.length };
}

describe("P0 encrypted guest adoption concurrency", () => {
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    await resetAccountScopeForTests();
    resetEncryptedGuestAdoptionGateForTests();
    setBeforeAdoptionImportWriteHookForTests(null);
    setAfterAdoptionDestinationSealHookForTests(null);
    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(null);
    setBeforeAdoptionRollbackResealHookForTests(null);
    setBeforePlaintextHeadSealCasHookForTests(null);
    ls = memoryStorage();
    setAccountScopeStorageForTests(ls);
    Object.defineProperty(globalThis, "localStorage", {
      value: ls,
      configurable: true,
      writable: true,
    });
    inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    resetVaultKeySessionForTests(null);
  });

  afterEach(async () => {
    setBeforeAdoptionImportWriteHookForTests(null);
    setAfterAdoptionDestinationSealHookForTests(null);
    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(null);
    setBeforeAdoptionRollbackResealHookForTests(null);
    setBeforePlaintextHeadSealCasHookForTests(null);
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    resetEncryptedGuestAdoptionGateForTests();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("1. destination creation between existence check and import is a conflict (no overwrite)", async () => {
    const guestId = "local-guest:conc-create";
    const clerkId = "user_clerk_conc_create";
    const destPass = "dest-conc-create";
    const GUEST = "guest-body-must-not-clobber";
    const CONCURRENT = "concurrent-destination-winner";

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.enableEncryption({
      passphrase: destPass,
      acknowledgedLockout: true,
    });
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    await clerkStorage.prepareEncryptionAtRest(clerkId);
    clerkSession.lock();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    await inner.write(guestId, "race.md", GUEST);

    // Simulate TOCTOU: after adoption observes absence, a concurrent writer creates
    // the destination note. Create-only must treat this as conflict, not overwrite.
    setBeforeAdoptionImportWriteHookForTests(async ({ path, clerkUserId }) => {
      if (path === "race.md" && clerkUserId === clerkId) {
        await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
        const driver = getAccountScopedStorageDriver(clerkId)!;
        const session = new VaultKeySession(driver);
        resetVaultKeySessionForTests(session);
        await session.unlock(destPass);
        const storage = new EncryptedVaultStorage(
          inner,
          buildVaultCryptoAccess(session),
        );
        await storage.write(clerkId, "race.md", CONCURRENT);
        session.lock();
      }
    });

    // Also plant via writeCreateOnly / write proxies so the baseline check-then-write
    // path (which never calls the import hook) still races and overwrites.
    const racingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "race.md") {
              const existing = await target.read(userId, path);
              if (existing == null) {
                await target.write(userId, path, CONCURRENT);
              }
            }
            return target.write(userId, path, content);
          };
        }
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "race.md") {
              const existing = await target.read(userId, path);
              if (existing == null) {
                await target.write(userId, path, CONCURRENT);
              }
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      destinationPassphrase: destPass,
      storage: racingStorage as unknown as typeof inner,
      baseStorage: ls,
    });

    expect(result.notesImported).toBe(0);
    expect(result.notesConflicted).toBe(1);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "race.md")).toBe(CONCURRENT);
    expect(await inner.read(guestId, "race.md")).toBe(GUEST);
  });

  test("2. destination modification after import but before rollback is not deleted", async () => {
    const guestId = "local-guest:conc-rb-mod";
    const clerkId = "user_clerk_conc_rb_mod";
    const destPass = "dest-rb-mod";
    // Lexicographic order: keep first, then fail.
    const KEEP = "a-keep.md";
    const FAIL = "z-fail.md";
    const GUEST_A = "guest-import-a-body";
    const GUEST_B = "guest-import-b-body";
    const CONCURRENT = "concurrent-edit-after-import";

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.enableEncryption({
      passphrase: destPass,
      acknowledgedLockout: true,
    });
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    await clerkStorage.prepareEncryptionAtRest(clerkId);
    clerkSession.lock();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    await inner.write(guestId, KEEP, GUEST_A);
    await inner.write(guestId, FAIL, GUEST_B);

    let importedKeep = false;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(destPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, KEEP, CONCURRENT);
              session.lock();
              throw new Error("forced_second_import_fail");
            }
            const outcome = await target.writeCreateOnly(userId, path, content);
            if (
              outcome === "created" &&
              userId === clerkId &&
              path === KEEP
            ) {
              importedKeep = true;
            }
            return outcome;
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(destPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, KEEP, CONCURRENT);
              session.lock();
              throw new Error("forced_second_import_fail");
            }
            await target.write(userId, path, content);
            if (userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        destinationPassphrase: destPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.rollbackConflicts.some((c) => c.kind === "imported_note_delete")).toBe(
      true,
    );

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, KEEP)).toBe(CONCURRENT);
    expect(await inner.read(clerkId, FAIL)).toBeNull();
    expect(await inner.read(guestId, KEEP)).toBe(GUEST_A);
  });

  test("3. concurrent destination modification during seal-before-enable aborts adoption", async () => {
    const guestId = "local-guest:conc-seal";
    const clerkId = "user_clerk_conc_seal";
    const guestPass = "guest-seal-pass";
    const DEST = "dest-plaintext-during-seal";
    const CONCURRENT = "concurrent-plaintext-during-seal";
    const SECRET = "guest-secret-seal-race";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "from-guest.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "preexist.md", DEST);

    setBeforePlaintextHeadSealCasHookForTests(async ({ path }) => {
      if (path === "preexist.md") {
        await inner.write(clerkId, "preexist.md", CONCURRENT);
      }
    });

    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    expect(await inner.read(clerkId, "from-guest.md")).toBeNull();
    const raw = await inner.read(clerkId, "preexist.md");
    expect(raw).not.toBeNull();
    // Concurrent writer's content must survive — never rolled back to DEST.
    expect(raw).not.toBe(DEST);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    if (isEncryptedNoteEnvelope(raw!)) {
      // Seal eventually encrypted the concurrent plaintext; keep the key and
      // encryption-enabled so surviving ciphertext is unlockable. Do not
      // CAS-restore the pre-race snapshot over the concurrent writer's bytes.
      expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
      expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    } else {
      expect(raw).toBe(CONCURRENT);
    }

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    const gStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(gSession),
    );
    expect(await gStorage.read(guestId, "from-guest.md")).toBe(SECRET);
  });

  test("4. interrupted adoption followed by retry succeeds without clobbering", async () => {
    const guestId = "local-guest:conc-retry";
    const clerkId = "user_clerk_conc_retry";
    const destPass = "dest-retry-pass";
    const SECRET = "guest-retry-secret-body";

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.enableEncryption({
      passphrase: destPass,
      acknowledgedLockout: true,
    });
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    await clerkStorage.prepareEncryptionAtRest(clerkId);
    clerkSession.lock();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    await inner.write(guestId, "retry.md", SECRET);

    let attempts = 0;
    const flakyStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "retry.md" && attempts === 0) {
              attempts += 1;
              throw new Error("forced_interrupt_before_create");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "retry.md" && attempts === 0) {
              attempts += 1;
              throw new Error("forced_interrupt_before_create");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        destinationPassphrase: destPass,
        storage: flakyStorage as unknown as typeof inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    expect(await inner.read(clerkId, "retry.md")).toBeNull();
    expect(await inner.read(guestId, "retry.md")).not.toBeNull();

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      destinationPassphrase: destPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "retry.md")).toBe(SECRET);
  });

  test("5. rollback conflict retains encryption key (no orphaned ciphertext)", async () => {
    const guestId = "local-guest:conc-key-retain";
    const clerkId = "user_clerk_conc_key";
    const guestPass = "guest-key-retain";
    const DEST = "dest-plaintext-key-retain-body";
    const SECRET = "guest-secret-key-retain";
    const CONCURRENT = "concurrent-reseal-after-adoption-seal";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "existing.md", DEST);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();

    let sealedExisting = false;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              expect(sealedExisting).toBe(true);
              const sealed = await target.read(clerkId, "existing.md");
              expect(sealed).not.toBeNull();
              expect(isEncryptedNoteEnvelope(sealed!)).toBe(true);
              // Concurrent writer reseals under the installed dest key — new
              // ciphertext must not be clobbered by unconditional plaintext restore,
              // and the key must be retained so it stays recoverable.
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(guestPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, "existing.md", CONCURRENT);
              session.lock();
              throw new Error("forced_import_fail_after_seal");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              expect(sealedExisting).toBe(true);
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(guestPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, "existing.md", CONCURRENT);
              session.lock();
              throw new Error("forced_import_fail_after_seal");
            }
            return target.write(userId, path, content);
          };
        }
        if (prop === "compareAndSetNoteContent") {
          return async (
            userId: string,
            path: string,
            expected: string,
            next: string,
          ) => {
            const outcome = await target.compareAndSetNoteContent(
              userId,
              path,
              expected,
              next,
            );
            if (
              outcome === "written" &&
              userId === clerkId &&
              path === "existing.md" &&
              isEncryptedNoteEnvelope(next)
            ) {
              sealedExisting = true;
            }
            return outcome;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "sealed_head_restore"),
    ).toBe(true);
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);

    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "existing.md")).toBe(CONCURRENT);

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    const gStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(gSession),
    );
    expect(await gStorage.read(guestId, "import-me.md")).toBe(SECRET);
  });

  test("6. partial destination seal then fail restores already-sealed notes to plaintext", async () => {
    const guestId = "local-guest:conc-partial-seal";
    const clerkId = "user_clerk_conc_partial";
    const guestPass = "guest-partial-seal";
    const FIRST = "dest-first-plaintext-body";
    const SECOND = "dest-second-plaintext-body";
    const SECRET = "guest-secret-partial-seal";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "from-guest.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a-first.md", FIRST);
    await inner.write(clerkId, "z-second.md", SECOND);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    // Fail while sealing the second head — first head is already sealed.
    // Pre-fix head left sealedHeads empty until after full seal+verify, so
    // a-first.md stayed ciphertext with encryption-enabled still false.
    setBeforePlaintextHeadSealCasHookForTests(async ({ path }) => {
      if (path === "z-second.md") {
        throw new Error("forced_fail_after_first_dest_head_sealed");
      }
    });

    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    const firstRaw = await inner.read(clerkId, "a-first.md");
    expect(firstRaw).toBe(FIRST);
    expect(isEncryptedNoteEnvelope(firstRaw!)).toBe(false);
    expect(await inner.read(clerkId, "z-second.md")).toBe(SECOND);
    expect(isEncryptedNoteEnvelope((await inner.read(clerkId, "z-second.md"))!)).toBe(
      false,
    );
    expect(await inner.read(clerkId, "from-guest.md")).toBeNull();
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    const gStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(gSession),
    );
    expect(await gStorage.read(guestId, "from-guest.md")).toBe(SECRET);
  });

  test("7. P1-1: encrypted→plaintext rollback after 2nd import fail does not keep guest key", async () => {
    const guestId = "local-guest:p1-1-pt-dest";
    const clerkId = "user_clerk_p1_1_pt_dest";
    const guestPass = "guest-p1-1-pt-pass";
    // Lexicographic: first import succeeds, second fails.
    const KEEP = "a-keep.md";
    const FAIL = "z-fail.md";
    const BODY_A = "guest-p1-1-keep-body-plaintext-dest";
    const BODY_B = "guest-p1-1-fail-body-plaintext-dest";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, KEEP, BODY_A);
    await guestStorage.write(guestId, FAIL, BODY_B);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    let importedKeep = false;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              throw new Error("forced_second_import_fail_p1_1_pt");
            }
            const outcome = await target.writeCreateOnly(userId, path, content);
            if (outcome === "created" && userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
            return outcome;
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              throw new Error("forced_second_import_fail_p1_1_pt");
            }
            await target.write(userId, path, content);
            if (userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).not.toBe("rollback_conflict");

    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);
    expect(await inner.read(clerkId, KEEP)).toBeNull();
    expect(await inner.read(clerkId, FAIL)).toBeNull();

    const destRevisions = await inner.listAllRevisionsForUser(clerkId);
    for (const row of destRevisions) {
      expect(isEncryptedNoteEnvelope(row.markdown)).toBe(false);
    }
    const destHeads = await inner.listNoteHeads(clerkId);
    expect(destHeads).toEqual([]);

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    const gStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(gSession),
    );
    expect(await gStorage.read(guestId, KEEP)).toBe(BODY_A);
    expect(await gStorage.read(guestId, FAIL)).toBe(BODY_B);
  });

  test("8. P1-1: encrypted→encrypted rollback after 2nd import fail restores pre-adoption state", async () => {
    const guestId = "local-guest:p1-1-enc-dest";
    const clerkId = "user_clerk_p1_1_enc_dest";
    const guestPass = "guest-p1-1-enc-pass";
    const destPass = "dest-p1-1-enc-pass";
    const KEEP = "a-keep.md";
    const FAIL = "z-fail.md";
    const BODY_A = "guest-p1-1-keep-body-enc-dest";
    const BODY_B = "guest-p1-1-fail-body-enc-dest";
    const PREEXIST = "preexist-dest-only.md";
    const PREEXIST_BODY = "destination-preexist-plaintext-body";

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const clerkSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(clerkSession);
    await clerkSession.enableEncryption({
      passphrase: destPass,
      acknowledgedLockout: true,
    });
    const clerkStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(clerkSession),
    );
    await clerkStorage.prepareEncryptionAtRest(clerkId);
    await clerkStorage.write(clerkId, PREEXIST, PREEXIST_BODY);
    const priorWrap = readWrappedVaultKey(clerkDriver);
    expect(priorWrap).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    clerkSession.lock();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, KEEP, BODY_A);
    await guestStorage.write(guestId, FAIL, BODY_B);
    guestSession.lock();

    let importedKeep = false;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              throw new Error("forced_second_import_fail_p1_1_enc");
            }
            const outcome = await target.writeCreateOnly(userId, path, content);
            if (outcome === "created" && userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
            return outcome;
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              throw new Error("forced_second_import_fail_p1_1_enc");
            }
            await target.write(userId, path, content);
            if (userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        destinationPassphrase: destPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).not.toBe("rollback_conflict");

    expect(readWrappedVaultKey(clerkDriver)).toEqual(priorWrap);
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(await inner.read(clerkId, KEEP)).toBeNull();
    expect(await inner.read(clerkId, FAIL)).toBeNull();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, PREEXIST)).toBe(PREEXIST_BODY);
    expect(await storage.read(clerkId, KEEP)).toBeNull();

    const destRevisions = await inner.listAllRevisionsForUser(clerkId);
    const importedPaths = new Set([KEEP, FAIL]);
    for (const row of destRevisions) {
      expect(importedPaths.has(row.path)).toBe(false);
    }

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    const gStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(gSession),
    );
    expect(await gStorage.read(guestId, KEEP)).toBe(BODY_A);
    expect(await gStorage.read(guestId, FAIL)).toBe(BODY_B);
  });

  test("9. archived orphan revision on an imported note is a rollback conflict", async () => {
    const guestId = "local-guest:p1-1-orphan";
    const clerkId = "user_clerk_p1_1_orphan";
    const guestPass = "guest-p1-1-orphan-pass";
    const KEEP = "a-keep.md";
    const FAIL = "z-fail.md";
    const BODY_A = "guest-p1-1-keep-body-orphan";
    const BODY_B = "guest-p1-1-fail-body-orphan";
    const ORPHAN = "remote-orphan-archived-during-adoption";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, KEEP, BODY_A);
    await guestStorage.write(guestId, FAIL, BODY_B);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    let importedKeep = false;
    let importedNoteId: string | null = null;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === FAIL) {
              expect(importedKeep).toBe(true);
              const head = await target.getNoteHead(clerkId, KEEP);
              expect(head).not.toBeNull();
              importedNoteId = head!.noteId;
              await target.storeOrphanRevision(
                clerkId,
                createNoteRevision({
                  noteId: head!.noteId,
                  path: KEEP,
                  markdown: ORPHAN,
                  operation: "update",
                  parentRevisionIds: [head!.currentRevisionId!],
                }),
              );
              throw new Error("forced_second_import_fail_orphan");
            }
            const outcome = await target.writeCreateOnly(userId, path, content);
            if (outcome === "created" && userId === clerkId && path === KEEP) {
              importedKeep = true;
            }
            return outcome;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "imported_note_delete"),
    ).toBe(true);
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);

    expect(importedNoteId).not.toBeNull();
    expect(await inner.read(clerkId, KEEP)).not.toBeNull();
    expect(isEncryptedNoteEnvelope((await inner.read(clerkId, KEEP))!)).toBe(true);
    // Retain-key exit reseals plaintext at rest (including the injected orphan).
    // Orphan content must still be present and recoverable under the retained key.
    const history = await inner.listRevisions(clerkId, importedNoteId!);
    expect(history.length).toBeGreaterThan(0);
    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const retained = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(retained);
    await retained.unlock(guestPass);
    const unlocked = retained.requireUnlocked();
    let orphanRecovered = false;
    for (const row of history) {
      if (row.markdown == null) continue;
      if (row.markdown === ORPHAN) {
        orphanRecovered = true;
        break;
      }
      if (!isEncryptedNoteEnvelope(row.markdown)) continue;
      try {
        const plain = await decryptNoteContent({
          vaultKey: unlocked.vaultKey,
          expectedKeyId: unlocked.keyId,
          userId: clerkId,
          path: KEEP,
          envelope: row.markdown,
          noteId: importedNoteId!,
          revisionId: row.revisionId,
        });
        if (plain === ORPHAN) {
          orphanRecovered = true;
          break;
        }
      } catch {
        // try next revision
      }
    }
    retained.lock();
    expect(orphanRecovered).toBe(true);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
  });

  test("10. multi-note concurrent-edit rollback retains key with zero plaintext at rest; recovery + retry", async () => {
    const guestId = "local-guest:conc-multi-pt";
    const clerkId = "user_clerk_conc_multi_pt";
    const guestPass = "guest-multi-pt-pass";
    const DEST_A_V1 = "dest-note-a-revision-v1-body";
    const DEST_A_TIP = "dest-note-a-tip-plaintext-body";
    const DEST_B_V1 = "dest-note-b-revision-v1-body";
    const DEST_B_TIP = "dest-note-b-tip-plaintext-body";
    const DEST_C = "dest-note-c-single-plaintext-body";
    const SECRET = "guest-secret-multi-pt-import";
    const CONCURRENT = "concurrent-edit-on-note-a-mid-adoption";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a-note.md", DEST_A_V1);
    await inner.write(clerkId, "a-note.md", DEST_A_TIP);
    await inner.write(clerkId, "b-note.md", DEST_B_V1);
    await inner.write(clerkId, "b-note.md", DEST_B_TIP);
    await inner.write(clerkId, "c-note.md", DEST_C);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    // P2-2: surviving ciphertext must take the pre-restore retain-key exit —
    // never fall through to a plaintext restore window. Disabling the
    // `if (mustRetainKey)` branch makes this assertion fail while other checks
    // can still pass via restore+reseal.
    let plaintextRestoreHookCalled = false;
    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      plaintextRestoreHookCalled = true;
    });

    let sealedExisting = false;
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              expect(sealedExisting).toBe(true);
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(guestPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, "a-note.md", CONCURRENT);
              session.lock();
              throw new Error("forced_import_fail_multi_note_after_seal");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              expect(sealedExisting).toBe(true);
              await bindAccountScope({
                userId: clerkId,
                rememberedUserId: clerkId,
              });
              const driver = getAccountScopedStorageDriver(clerkId)!;
              const session = new VaultKeySession(driver);
              resetVaultKeySessionForTests(session);
              await session.unlock(guestPass);
              const storage = new EncryptedVaultStorage(
                target,
                buildVaultCryptoAccess(session),
              );
              await storage.write(clerkId, "a-note.md", CONCURRENT);
              session.lock();
              throw new Error("forced_import_fail_multi_note_after_seal");
            }
            return target.write(userId, path, content);
          };
        }
        if (prop === "compareAndSetNoteContent") {
          return async (
            userId: string,
            path: string,
            expected: string,
            next: string,
          ) => {
            const outcome = await target.compareAndSetNoteContent(
              userId,
              path,
              expected,
              next,
            );
            if (
              outcome === "written" &&
              userId === clerkId &&
              isEncryptedNoteEnvelope(next)
            ) {
              sealedExisting = true;
            }
            return outcome;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "sealed_head_restore"),
    ).toBe(true);
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);
    expect(plaintextRestoreHookCalled).toBe(false);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(await inner.read(clerkId, "import-me.md")).toBeNull();

    const afterRollbackPlain = await findPlaintextAtRestInDestinationStore(
      inner,
      clerkId,
    );
    expect(afterRollbackPlain).toEqual({ heads: [], revisions: [], total: 0 });

    // Recovery: unlock with the retained key; content intact; still zero plaintext.
    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const recovered = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(recovered);
    await recovered.unlock(guestPass);
    const recoveredStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(recovered),
    );
    expect(await recoveredStorage.read(clerkId, "a-note.md")).toBe(CONCURRENT);
    expect(await recoveredStorage.read(clerkId, "b-note.md")).toBe(DEST_B_TIP);
    expect(await recoveredStorage.read(clerkId, "c-note.md")).toBe(DEST_C);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);
    recovered.lock();

    // Successful adoption retry: all notes present once; zero plaintext.
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const gDriver = getAccountScopedStorageDriver(guestId)!;
    const gSession = new VaultKeySession(gDriver);
    resetVaultKeySessionForTests(gSession);
    await gSession.unlock(guestPass);
    expect(
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(gSession),
      ).read(guestId, "import-me.md"),
    ).toBe(SECRET);
    gSession.lock();

    const retry = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      // Destination kept the guest-installed wrap after conflict rollback.
      destinationPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(retry.notesImported).toBe(1);
    expect(retry.notesConflicted).toBe(0);

    const paths = (await inner.list(clerkId, "", true)).sort();
    expect(paths).toEqual(["a-note.md", "b-note.md", "c-note.md", "import-me.md"]);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const finalSession = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(finalSession);
    await finalSession.unlock(guestPass);
    const finalStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(finalSession),
    );
    expect(await finalStorage.read(clerkId, "a-note.md")).toBe(CONCURRENT);
    expect(await finalStorage.read(clerkId, "b-note.md")).toBe(DEST_B_TIP);
    expect(await finalStorage.read(clerkId, "c-note.md")).toBe(DEST_C);
    expect(await finalStorage.read(clerkId, "import-me.md")).toBe(SECRET);
  });

  test("11. TOCTOU: concurrent encrypted edit after disable decision retains key and reseals restored plaintext", async () => {
    const guestId = "local-guest:conc-toctou-rb";
    const clerkId = "user_clerk_conc_toctou_rb";
    const guestPass = "guest-toctou-rb-pass";
    const DEST_A = "dest-toctou-a-plaintext-body";
    const DEST_B = "dest-toctou-b-plaintext-body";
    const SECRET = "guest-secret-toctou-import";
    const CONCURRENT = "concurrent-encrypted-edit-after-disable-decision";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a-note.md", DEST_A);
    await inner.write(clerkId, "b-note.md", DEST_B);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    // Fail import after destination seal completes — pre-check sees only
    // removable sealed snapshots and decides disable. Inject concurrent
    // encrypted edit in the window before plaintext CAS restore.
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_for_toctou_rollback");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_for_toctou_rollback");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async ({ clerkUserId }) => {
      expect(clerkUserId).toBe(clerkId);
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      expect(readWrappedVaultKey(driver)).not.toBeNull();
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      const storage = new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      );
      await storage.write(clerkId, "a-note.md", CONCURRENT);
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "sealed_head_restore"),
    ).toBe(true);
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);

    // Key must be retained — concurrent ciphertext still depends on it.
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(await inner.read(clerkId, "import-me.md")).toBeNull();

    const plain = await findPlaintextAtRestInDestinationStore(inner, clerkId);
    expect(plain).toEqual({ heads: [], revisions: [], total: 0 });

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    // Concurrent edit and restored sibling must both decrypt (no orphaned ciphertext).
    expect(await storage.read(clerkId, "a-note.md")).toBe(CONCURRENT);
    expect(await storage.read(clerkId, "b-note.md")).toBe(DEST_B);
  });

  test("12. reseal failure surfaces plaintext_reseal_failed and retains wrap", async () => {
    const guestId = "local-guest:conc-reseal-fail";
    const clerkId = "user_clerk_conc_reseal_fail";
    const guestPass = "guest-reseal-fail-pass";
    const DEST_A = "dest-reseal-fail-a-plaintext-body";
    const DEST_B = "dest-reseal-fail-b-plaintext-body";
    const SECRET = "guest-secret-reseal-fail-import";
    const CONCURRENT = "concurrent-edit-forcing-key-retain-for-reseal";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a-note.md", DEST_A);
    await inner.write(clerkId, "b-note.md", DEST_B);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_for_reseal_failure");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_for_reseal_failure");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    // Force retain-after-restore via concurrent encrypted edit before plaintext restore.
    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      ).write(clerkId, "a-note.md", CONCURRENT);
      session.lock();
    });

    // Lock the adoption session before reseal — 082cb01 swallowed this silently.
    setBeforeAdoptionRollbackResealHookForTests(({ session }) => {
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);
    const resealFails = err.rollbackConflicts.filter(
      (c) => c.kind === "plaintext_reseal_failed",
    );
    expect(resealFails.length).toBeGreaterThan(0);
    expect(resealFails.every((c) => c.reason === "session_locked")).toBe(true);
    expect(resealFails.some((c) => c.path === "b-note.md")).toBe(true);

    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
  });

  test("13. P2-1: partial seal fail after concurrent ciphertext reseals remaining plaintext under retained key", async () => {
    // Repro from independent review Probe A2: destination starts plaintext with
    // a.md / b.md / c.md; a.md seals then is concurrently overwritten with
    // ciphertext; sealing fails on b.md; rollback retains the key. Unsealed
    // plaintext must be resealed — never left at rest. Fail seal via the
    // pre-CAS hook (not a permanent CAS throw) so rollback reseal can succeed.
    const guestId = "local-guest:conc-p2-1-reseal";
    const clerkId = "user_clerk_conc_p2_1_reseal";
    const guestPass = "guest-p2-1-reseal-pass";
    const SECRET = "guest-secret-p2-1-partial-seal";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", "a-v1");
    await inner.write(clerkId, "a.md", "a-v2");
    await inner.write(clerkId, "b.md", "b-v1-plaintext");
    await inner.write(clerkId, "c.md", "c-v1-plaintext");
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    let concurrentDone = false;
    setAfterAdoptionDestinationSealHookForTests(async ({ kind, path }) => {
      if (kind === "head" && path === "a.md" && !concurrentDone) {
        concurrentDone = true;
        // Encryption-enabled is still false mid-seal; write raw ciphertext
        // under the installed wrap (same as the independent review probe).
        await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
        const driver = getAccountScopedStorageDriver(clerkId)!;
        const session = new VaultKeySession(driver);
        resetVaultKeySessionForTests(session);
        await session.unlock(guestPass);
        const unlocked = session.requireUnlocked();
        const envelope = await encryptNoteContent({
          vaultKey: unlocked.vaultKey,
          keyId: unlocked.keyId,
          userId: clerkId,
          path: "a.md",
          plaintext: "a-concurrent-ciphertext",
        });
        await inner.write(clerkId, "a.md", envelope);
        session.lock();
      }
    });

    setBeforePlaintextHeadSealCasHookForTests(({ path }) => {
      if (path === "b.md") {
        throw new Error("injected_seal_error_on_b");
      }
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);

    const plain = await findPlaintextAtRestInDestinationStore(inner, clerkId);
    expect(plain).toEqual({ heads: [], revisions: [], total: 0 });

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "a.md")).toBe("a-concurrent-ciphertext");
    expect(await storage.read(clerkId, "b.md")).toBe("b-v1-plaintext");
    expect(await storage.read(clerkId, "c.md")).toBe("c-v1-plaintext");
  });

  test("14. P2-1: retain-key reseal failure surfaces plaintext_reseal_failed for unsealed notes", async () => {
    const guestId = "local-guest:conc-p2-1-reseal-fail";
    const clerkId = "user_clerk_conc_p2_1_reseal_fail";
    const guestPass = "guest-p2-1-reseal-fail-pass";
    const SECRET = "guest-secret-p2-1-reseal-fail";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", "a-v1");
    await inner.write(clerkId, "a.md", "a-v2");
    await inner.write(clerkId, "b.md", "b-v1-plaintext");
    await inner.write(clerkId, "c.md", "c-v1-plaintext");
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    let concurrentDone = false;
    setAfterAdoptionDestinationSealHookForTests(async ({ kind, path }) => {
      if (kind === "head" && path === "a.md" && !concurrentDone) {
        concurrentDone = true;
        await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
        const driver = getAccountScopedStorageDriver(clerkId)!;
        const session = new VaultKeySession(driver);
        resetVaultKeySessionForTests(session);
        await session.unlock(guestPass);
        const unlocked = session.requireUnlocked();
        const envelope = await encryptNoteContent({
          vaultKey: unlocked.vaultKey,
          keyId: unlocked.keyId,
          userId: clerkId,
          path: "a.md",
          plaintext: "a-concurrent-ciphertext",
        });
        await inner.write(clerkId, "a.md", envelope);
        session.lock();
      }
    });

    setBeforePlaintextHeadSealCasHookForTests(({ path }) => {
      if (path === "b.md") {
        throw new Error("injected_seal_error_on_b");
      }
    });

    // Force retain-key reseal to fail — must surface plaintext_reseal_failed.
    setBeforeAdoptionRollbackResealHookForTests(({ session }) => {
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);
    const resealFails = err.rollbackConflicts.filter(
      (c) => c.kind === "plaintext_reseal_failed",
    );
    expect(resealFails.length).toBeGreaterThan(0);
    expect(resealFails.every((c) => c.reason === "session_locked")).toBe(true);
    expect(resealFails.some((c) => c.path === "b.md")).toBe(true);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
  });

  // --- Item 1: zero plaintext before successful encrypted adoption ---
  // (a)/(b)/(c) must FAIL on d6902fc where success skips residual plaintext repair.
  // Final-sweep test covers already-working rollback behaviour at ~L1550.

  test("15. (a) transient seal failure rolls back; retry succeeds with zero plaintext", async () => {
    const guestId = "local-guest:conc-item1-a";
    const clerkId = "user_clerk_conc_item1_a";
    const guestPass = "guest-item1-a-pass";
    const SECRET = "guest-secret-item1-a-import";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "dest-a.md", "dest-a-plaintext-body");
    await inner.write(clerkId, "dest-b.md", "dest-b-plaintext-body");
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    let sealFailuresRemaining = 1;
    setBeforePlaintextHeadSealCasHookForTests(({ path }) => {
      if (path === "dest-b.md" && sealFailuresRemaining > 0) {
        sealFailuresRemaining -= 1;
        throw new Error("transient_seal_storage_failure");
      }
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    expect((caught as EncryptedGuestAdoptionError).code).toBe("reseal_failed");
    expect(await inner.read(clerkId, "import-me.md")).toBeNull();

    setBeforePlaintextHeadSealCasHookForTests(null);

    const retry = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(retry.notesImported).toBe(1);
    expect(retry.notesConflicted).toBe(0);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "import-me.md")).toBe(SECRET);
    expect(await storage.read(clerkId, "dest-a.md")).toBe("dest-a-plaintext-body");
    expect(await storage.read(clerkId, "dest-b.md")).toBe("dest-b-plaintext-body");
  });

  test("16. (b) retry after plaintext_reseal_failed repairs residual plaintext via CAS", async () => {
    const guestId = "local-guest:conc-item1-b";
    const clerkId = "user_clerk_conc_item1_b";
    const guestPass = "guest-item1-b-pass";
    const DEST_A = "dest-item1-b-a-plaintext-body";
    const DEST_B = "dest-item1-b-b-plaintext-body";
    const SECRET = "guest-secret-item1-b-import";
    const CONCURRENT = "concurrent-ciphertext-forcing-key-retain-item1-b";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", DEST_A);
    await inner.write(clerkId, "b.md", DEST_B);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_b");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_b");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      ).write(clerkId, "a.md", CONCURRENT);
      session.lock();
    });

    setBeforeAdoptionRollbackResealHookForTests(({ session }) => {
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const firstErr = caught as EncryptedGuestAdoptionError;
    expect(firstErr.code).toBe("rollback_conflict");
    expect(
      firstErr.rollbackConflicts.some((c) => c.kind === "plaintext_reseal_failed"),
    ).toBe(true);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);

    const residualAfterFirst = await findPlaintextAtRestInDestinationStore(
      inner,
      clerkId,
    );
    expect(residualAfterFirst.total).toBeGreaterThan(0);
    expect(residualAfterFirst.heads.some((h) => h.path === "b.md")).toBe(true);

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(null);
    setBeforeAdoptionRollbackResealHookForTests(null);

    // Retry must repair residual plaintext under the retained key and succeed.
    const retry = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      destinationPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(retry.notesImported).toBe(1);
    expect(retry.notesConflicted).toBe(0);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "import-me.md")).toBe(SECRET);
    expect(await storage.read(clerkId, "a.md")).toBe(CONCURRENT);
    expect(await storage.read(clerkId, "b.md")).toBe(DEST_B);
  });

  test("17. (c) forced CAS failure repairing residual plaintext does not report success", async () => {
    const guestId = "local-guest:conc-item1-c";
    const clerkId = "user_clerk_conc_item1_c";
    const guestPass = "guest-item1-c-pass";
    const DEST_A = "dest-item1-c-a-plaintext-body";
    const DEST_B = "dest-item1-c-b-plaintext-body";
    const SECRET = "guest-secret-item1-c-import";
    const CONCURRENT = "concurrent-ciphertext-forcing-key-retain-item1-c";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", DEST_A);
    await inner.write(clerkId, "b.md", DEST_B);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_c");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_c");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      ).write(clerkId, "a.md", CONCURRENT);
      session.lock();
    });
    setBeforeAdoptionRollbackResealHookForTests(({ session }) => {
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    expect(
      (caught as EncryptedGuestAdoptionError).rollbackConflicts.some(
        (c) => c.kind === "plaintext_reseal_failed",
      ),
    ).toBe(true);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).heads.some(
        (h) => h.path === "b.md",
      ),
    ).toBe(true);

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(null);
    setBeforeAdoptionRollbackResealHookForTests(null);

    // Retry: force CAS failure when repairing residual plaintext on b.md.
    const casFailStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "compareAndSetNoteContent") {
          return async (
            userId: string,
            path: string,
            expected: string,
            next: string,
          ) => {
            if (
              userId === clerkId &&
              path === "b.md" &&
              !isEncryptedNoteEnvelope(expected) &&
              isEncryptedNoteEnvelope(next)
            ) {
              return "conflict" as const;
            }
            return target.compareAndSetNoteContent(userId, path, expected, next);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let retryCaught: unknown;
    let retryResult: Awaited<
      ReturnType<typeof adoptEncryptedLocalGuestVaultOnSignIn>
    > | null = null;
    try {
      retryResult = await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        destinationPassphrase: guestPass,
        storage: casFailStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      retryCaught = error;
    }
    expect(retryResult).toBeNull();
    expect(retryCaught).toBeInstanceOf(EncryptedGuestAdoptionError);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).heads.some(
        (h) => h.path === "b.md",
      ),
    ).toBe(true);
  });

  test("18. final plaintext sweep reports plaintext_remains when first reseal CAS lies", async () => {
    // Covers already-working retain-key final sweep (~encrypted-guest-adoption.ts:1550).
    // First CAS loop is told "written" without mutating storage; final sweep must
    // still surface plaintext_reseal_failed with reason plaintext_remains.
    const guestId = "local-guest:conc-item1-sweep";
    const clerkId = "user_clerk_conc_item1_sweep";
    const guestPass = "guest-item1-sweep-pass";
    const DEST_A = "dest-sweep-a-plaintext-body";
    const DEST_B = "dest-sweep-b-plaintext-body";
    const SECRET = "guest-secret-item1-sweep-import";
    const CONCURRENT = "concurrent-ciphertext-forcing-key-retain-sweep";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", DEST_A);
    await inner.write(clerkId, "b.md", DEST_B);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    let inRollbackReseal = false;
    setBeforeAdoptionRollbackResealHookForTests(() => {
      inRollbackReseal = true;
    });

    const lyingCasStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_sweep");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_sweep");
            }
            return target.write(userId, path, content);
          };
        }
        if (prop === "compareAndSetNoteContent") {
          return async (
            userId: string,
            path: string,
            expected: string,
            next: string,
          ) => {
            // Lie only during retain-key reseal of residual plaintext (b.md).
            if (
              inRollbackReseal &&
              userId === clerkId &&
              path === "b.md" &&
              !isEncryptedNoteEnvelope(expected) &&
              isEncryptedNoteEnvelope(next)
            ) {
              return "written" as const;
            }
            return target.compareAndSetNoteContent(userId, path, expected, next);
          };
        }
        if (prop === "compareAndSetRevisionMarkdown") {
          return async (
            userId: string,
            revisionId: string,
            expected: string,
            next: string,
          ) => {
            if (
              inRollbackReseal &&
              userId === clerkId &&
              !isEncryptedNoteEnvelope(expected) &&
              isEncryptedNoteEnvelope(next)
            ) {
              // Match head lie: claim revision reseal wrote without mutating so
              // only the final sweep reports plaintext_remains.
              return "written" as const;
            }
            return target.compareAndSetRevisionMarkdown(
              userId,
              revisionId,
              expected,
              next,
            );
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      ).write(clerkId, "a.md", CONCURRENT);
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: lyingCasStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    expect(err.code).toBe("rollback_conflict");
    expect(
      err.rollbackConflicts.some((c) => c.kind === "encryption_binding_retained"),
    ).toBe(true);
    const remains = err.rollbackConflicts.filter(
      (c) =>
        c.kind === "plaintext_reseal_failed" && c.reason === "plaintext_remains",
    );
    expect(remains.length).toBeGreaterThan(0);
    expect(remains.some((c) => c.path === "b.md")).toBe(true);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).heads.some(
        (h) => h.path === "b.md",
      ),
    ).toBe(true);
  });

  // --- Item 1 coverage gaps (#124 follow-up): revision-only residual + gate rollback ---

  test("19. retry with ONLY a history revision left plaintext is repaired before success", async () => {
    const guestId = "local-guest:conc-item1-rev-only";
    const clerkId = "user_clerk_conc_item1_rev_only";
    const guestPass = "guest-item1-rev-only-pass";
    const DEST_A = "dest-item1-rev-a-plaintext-body";
    const DEST_B_V1 = "dest-item1-rev-b-history-v1-body";
    const DEST_B_TIP = "dest-item1-rev-b-tip-plaintext-body";
    const SECRET = "guest-secret-item1-rev-only-import";
    const CONCURRENT = "concurrent-ciphertext-forcing-key-retain-rev-only";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "a.md", DEST_A);
    await inner.write(clerkId, "b.md", DEST_B_V1);
    await inner.write(clerkId, "b.md", DEST_B_TIP);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;

    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_rev_only");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_item1_rev_only");
            }
            return target.write(userId, path, content);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(async () => {
      await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
      const driver = getAccountScopedStorageDriver(clerkId)!;
      const session = new VaultKeySession(driver);
      resetVaultKeySessionForTests(session);
      await session.unlock(guestPass);
      await new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(session),
      ).write(clerkId, "a.md", CONCURRENT);
      session.lock();
    });
    setBeforeAdoptionRollbackResealHookForTests(({ session }) => {
      session.lock();
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    expect(
      (caught as EncryptedGuestAdoptionError).rollbackConflicts.some(
        (c) => c.kind === "plaintext_reseal_failed",
      ),
    ).toBe(true);
    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);

    setBeforeAdoptionRollbackPlaintextRestoreHookForTests(null);
    setBeforeAdoptionRollbackResealHookForTests(null);

    // Leave ONLY history revisions in plaintext: reseal residual heads under the
    // retained key so the success gate must rely on listAllRevisionsForUser.
    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const prepSession = new VaultKeySession(
      getAccountScopedStorageDriver(clerkId)!,
    );
    resetVaultKeySessionForTests(prepSession);
    await prepSession.unlock(guestPass);
    const unlockedPrep = prepSession.requireUnlocked();
    for (const path of await inner.list(clerkId, "", true)) {
      const raw = await readRawVaultBlob(inner, clerkId, path);
      if (raw == null || isEncryptedNoteEnvelope(raw)) continue;
      const head =
        typeof inner.getNoteHead === "function"
          ? await inner.getNoteHead(clerkId, path)
          : null;
      const envelope = await encryptNoteContent({
        vaultKey: unlockedPrep.vaultKey,
        keyId: unlockedPrep.keyId,
        userId: clerkId,
        path,
        plaintext: raw,
        noteId: head && !head.deleted ? head.noteId : undefined,
        revisionId:
          head && !head.deleted
            ? (head.currentRevisionId ?? undefined)
            : undefined,
      });
      const outcome = await inner.compareAndSetNoteContent(
        clerkId,
        path,
        raw,
        envelope,
      );
      expect(outcome).toBe("written");
    }
    prepSession.lock();

    const beforeRetry = await findPlaintextAtRestInDestinationStore(
      inner,
      clerkId,
    );
    expect(beforeRetry.heads.length).toBe(0);
    expect(beforeRetry.revisions.length).toBeGreaterThan(0);

    const retry = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      destinationPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(retry.notesImported).toBe(1);
    expect(retry.notesConflicted).toBe(0);
    expect(
      (await findPlaintextAtRestInDestinationStore(inner, clerkId)).total,
    ).toBe(0);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "import-me.md")).toBe(SECRET);
    expect(await storage.read(clerkId, "a.md")).toBe(CONCURRENT);
    expect(await storage.read(clerkId, "b.md")).toBe(DEST_B_TIP);
  });

  test("20. success-gate throw rolls back imported notes; guest data intact", async () => {
    const guestId = "local-guest:conc-item1-gate-rb";
    const clerkId = "user_clerk_conc_item1_gate_rb";
    const guestPass = "guest-item1-gate-rb-pass";
    const SECRET = "guest-secret-item1-gate-rb-import";
    const LEFTOVER = "leftover-plain-before-success-gate.md";
    const LEFTOVER_BODY = "plaintext-injected-after-import-must-block-success";

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestDriver = getAccountScopedStorageDriver(guestId)!;
    const guestSession = new VaultKeySession(guestDriver);
    resetVaultKeySessionForTests(guestSession);
    await guestSession.enableEncryption({
      passphrase: guestPass,
      acknowledgedLockout: true,
    });
    const guestStorage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestSession),
    );
    await guestStorage.prepareEncryptionAtRest(guestId);
    await guestStorage.write(guestId, "import-me.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });

    let injectedLeftover = false;
    setBeforeAdoptionImportWriteHookForTests(async ({ path }) => {
      if (injectedLeftover || path !== "import-me.md") return;
      injectedLeftover = true;
      // Bypass EncryptedVaultStorage so a raw plaintext head exists when the
      // success gate runs; force CAS failure so the gate cannot reseal it.
      await inner.write(clerkId, LEFTOVER, LEFTOVER_BODY);
    });

    const gateFailStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "compareAndSetNoteContent") {
          return async (
            userId: string,
            path: string,
            expected: string,
            next: string,
          ) => {
            if (
              userId === clerkId &&
              path === LEFTOVER &&
              !isEncryptedNoteEnvelope(expected) &&
              isEncryptedNoteEnvelope(next)
            ) {
              return "conflict" as const;
            }
            return target.compareAndSetNoteContent(userId, path, expected, next);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    let caught: unknown;
    try {
      await adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        storage: gateFailStorage as unknown as typeof inner,
        baseStorage: ls,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EncryptedGuestAdoptionError);
    const err = caught as EncryptedGuestAdoptionError;
    // Gate throws reseal_failed; if rollback then reports conflicts it wraps as
    // rollback_conflict while preserving the gate message.
    expect(err.message).toBe("destination_plaintext_remains_before_success");
    expect(
      err.code === "reseal_failed" || err.code === "rollback_conflict",
    ).toBe(true);

    // Rollback must expunge the create-only import; guest ciphertext stays.
    expect(await inner.read(clerkId, "import-me.md")).toBeNull();
    expect(await inner.read(guestId, "import-me.md")).not.toBeNull();
    expect(isEncryptedNoteEnvelope((await inner.read(guestId, "import-me.md"))!)).toBe(
      true,
    );

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    const guestAfter = new VaultKeySession(
      getAccountScopedStorageDriver(guestId)!,
    );
    resetVaultKeySessionForTests(guestAfter);
    await guestAfter.unlock(guestPass);
    const guestRead = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(guestAfter),
    );
    expect(await guestRead.read(guestId, "import-me.md")).toBe(SECRET);
    guestAfter.lock();
  });
});
