/**
 * Permanent regressions for all 4 guest → destination encryption combinations,
 * distinct source/destination passphrases, seal-before-enable on plaintext dest,
 * raw IndexedDB ciphertext/AAD inspection, and rollback cleanup.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  bindAccountScope,
  getAccountScopedStorageDriver,
  getActiveAccountUserId,
  resetAccountScopeForTests,
  setAccountScopeStorageForTests,
} from "@/lib/account/account-scope";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "@/lib/crypto/note-envelope";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";
import { adoptLocalGuestVaultOnSignIn } from "@/lib/account/local-guest-identity";
import {
  adoptEncryptedLocalGuestVaultOnSignIn,
  EncryptedGuestAdoptionError,
  inspectGuestAdoptionEncryptionNeeds,
  verifyAdoptedNoteRawSealedUnderDestination,
} from "@/lib/account/encrypted-guest-adoption";
import {
  readVaultEncryptionEnabled,
  readWrappedVaultKey,
} from "@/lib/crypto/vault-key-storage";
import { readRawVaultBlob } from "@/lib/crypto/note-migration";
import { resetEncryptedGuestAdoptionGateForTests } from "@/lib/account/guest-adoption-consent";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

describe("guest adoption encryption matrix (all 4 combinations)", () => {
  let ls: ReturnType<typeof memoryStorage>;
  let inner: ReturnType<typeof createTestIndexedDbVaultStorage>;

  beforeEach(async () => {
    setPbkdf2IterationsOverrideForTests(1_000);
    await resetAccountScopeForTests();
    resetEncryptedGuestAdoptionGateForTests();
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
    resetVaultKeySessionForTests(null);
    setPbkdf2IterationsOverrideForTests(null);
    resetEncryptedGuestAdoptionGateForTests();
    await resetAccountScopeForTests();
    setAccountScopeStorageForTests(null);
  });

  test("1. plaintext guest → plaintext destination: copy without clobbering", async () => {
    const guestId = "local-guest:plain-plain";
    const clerkId = "user_clerk_pp";
    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    await inner.write(guestId, "shared.md", "guest-shared");
    await inner.write(guestId, "only-guest.md", "guest-only");
    await inner.write(clerkId, "shared.md", "clerk-shared-keep");
    await inner.write(clerkId, "only-clerk.md", "clerk-only");

    const needs = await inspectGuestAdoptionEncryptionNeeds({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });
    expect(needs.requiresConsent).toBe(false);

    const result = await adoptLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);
    expect(result.notesConflicted).toBe(1);
    expect(await inner.read(clerkId, "only-guest.md")).toBe("guest-only");
    expect(await inner.read(clerkId, "shared.md")).toBe("clerk-shared-keep");
    expect(await inner.read(clerkId, "only-clerk.md")).toBe("clerk-only");
    expect(await inner.read(guestId, "only-guest.md")).toBe("guest-only");
  });

  test("2. plaintext guest → encrypted destination: seal imports under dest AAD", async () => {
    const guestId = "local-guest:plain-enc";
    const clerkId = "user_clerk_pe";
    const destPass = "dest-only-passphrase";
    const SECRET = "PLAINTEXT_GUEST_SECRET_q1";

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
    await clerkStorage.write(clerkId, "preexist.md", "already-there");
    clerkSession.lock();

    await bindAccountScope({ userId: guestId, rememberedUserId: guestId });
    await inner.write(guestId, "imported.md", SECRET);

    const needs = await inspectGuestAdoptionEncryptionNeeds({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });
    expect(needs.guestEncrypted).toBe(false);
    expect(needs.destinationEncrypted).toBe(true);
    expect(needs.needsDestinationPassphrase).toBe(true);

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      destinationPassphrase: destPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    const raw = await readRawVaultBlob(inner, clerkId, "imported.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(raw).not.toContain(SECRET);

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    const unlocked = new VaultKeySession(getAccountScopedStorageDriver(clerkId)!);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    await verifyAdoptedNoteRawSealedUnderDestination({
      storage: inner,
      clerkUserId: clerkId,
      guestUserId: guestId,
      path: "imported.md",
      plaintext: SECRET,
      destinationSession: unlocked,
    });
    const storage = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(unlocked),
    );
    expect(await storage.read(clerkId, "imported.md")).toBe(SECRET);
    expect(await storage.read(clerkId, "preexist.md")).toBe("already-there");
    expect(await inner.read(guestId, "imported.md")).toBe(SECRET);
  });

  test("3. encrypted guest → plaintext destination: seal existing dest notes before enable", async () => {
    const guestId = "local-guest:enc-plain";
    const clerkId = "user_clerk_ep";
    const guestPass = "guest-source-pass";
    const GUEST_SECRET = "GUEST_ENC_BODY_matrix3";
    const DEST_EXISTING = "DEST_PLAINTEXT_BEFORE_ENABLE";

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
    await guestStorage.write(guestId, "from-guest.md", GUEST_SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "preexist-plain.md", DEST_EXISTING);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);
    expect(isEncryptedNoteEnvelope((await inner.read(clerkId, "preexist-plain.md"))!)).toBe(
      false,
    );

    const needs = await inspectGuestAdoptionEncryptionNeeds({
      guestUserId: guestId,
      clerkUserId: clerkId,
      storage: inner,
      baseStorage: ls,
    });
    expect(needs.guestEncrypted).toBe(true);
    expect(needs.destinationEncrypted).toBe(false);

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    expect(readWrappedVaultKey(clerkDriver)).not.toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(true);

    // Existing destination plaintext must now be sealed under dest identity.
    const existingRaw = await readRawVaultBlob(inner, clerkId, "preexist-plain.md");
    expect(isEncryptedNoteEnvelope(existingRaw!)).toBe(true);
    expect(existingRaw).not.toContain(DEST_EXISTING);

    const importedRaw = await readRawVaultBlob(inner, clerkId, "from-guest.md");
    expect(isEncryptedNoteEnvelope(importedRaw!)).toBe(true);
    expect(importedRaw).not.toContain(GUEST_SECRET);

    const unlocked = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    await verifyAdoptedNoteRawSealedUnderDestination({
      storage: inner,
      clerkUserId: clerkId,
      guestUserId: guestId,
      path: "preexist-plain.md",
      plaintext: DEST_EXISTING,
      destinationSession: unlocked,
    });
    await verifyAdoptedNoteRawSealedUnderDestination({
      storage: inner,
      clerkUserId: clerkId,
      guestUserId: guestId,
      path: "from-guest.md",
      plaintext: GUEST_SECRET,
      destinationSession: unlocked,
    });
  });

  test("4. encrypted guest → encrypted destination: distinct source/dest passphrases", async () => {
    const guestId = "local-guest:enc-enc";
    const clerkId = "user_clerk_ee";
    const guestPass = "guest-SOURCE-pass-distinct";
    const destPass = "dest-TARGET-pass-distinct";
    const SECRET = "CROSS_KEY_RESEAL_SECRET_m4";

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
    await guestStorage.write(guestId, "cross.md", SECRET);
    guestSession.lock();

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
    await clerkStorage.write(clerkId, "dest-own.md", "dest-original");
    clerkSession.lock();

    // Wrong destination passphrase must fail and leave guest intact.
    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass,
        destinationPassphrase: "wrong-dest",
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toMatchObject({ code: "destination_unlock_failed" });
    expect(await inner.read(clerkId, "cross.md")).toBeNull();

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      destinationPassphrase: destPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    const raw = await readRawVaultBlob(inner, clerkId, "cross.md");
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
    expect(raw).not.toContain(SECRET);

    // Guest passphrase must NOT unlock destination wrap.
    const destSession = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(destSession);
    await expect(destSession.unlock(guestPass)).rejects.toThrow();
    await destSession.unlock(destPass);
    await verifyAdoptedNoteRawSealedUnderDestination({
      storage: inner,
      clerkUserId: clerkId,
      guestUserId: guestId,
      path: "cross.md",
      plaintext: SECRET,
      destinationSession: destSession,
    });
    const readable = new EncryptedVaultStorage(
      inner,
      buildVaultCryptoAccess(destSession),
    );
    expect(await readable.read(clerkId, "cross.md")).toBe(SECRET);
    expect(await readable.read(clerkId, "dest-own.md")).toBe("dest-original");
  });

  test("rollback restores destination notes, key, encryption-on, and leaves guest intact", async () => {
    const guestId = "local-guest:rollback";
    const clerkId = "user_clerk_rb";
    const guestPass = "guest-rb-pass";
    const DEST_PLAIN = "keep-me-plaintext-on-rollback";
    const SECRET = "guest-secret-for-rollback";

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
    await guestStorage.write(guestId, "a.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });
    await inner.write(clerkId, "existing.md", DEST_PLAIN);
    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    const activeBefore = getActiveAccountUserId();
    // Full IndexedDB API so create-only import + CAS seal/rollback are available;
    // fail only on the guest import create-only write.
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "a.md") {
              throw new Error("forced_import_fail");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "a.md") {
              throw new Error("forced_import_fail");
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
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    expect(getActiveAccountUserId()).toBe(activeBefore);
    expect(await inner.read(clerkId, "a.md")).toBeNull();
    // Existing destination plaintext restored (not left sealed / encryption-on).
    expect(await inner.read(clerkId, "existing.md")).toBe(DEST_PLAIN);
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
    expect(await gStorage.read(guestId, "a.md")).toBe(SECRET);
  });

  test("P1 A1: rollback restores destination revision history as plaintext (not sealed under deleted key)", async () => {
    const guestId = "local-guest:rb-revhist";
    const clerkId = "user_clerk_rb_rev";
    const guestPass = "guest-rb-rev-pass";
    const DEST_V1 = "dest-revision-history-v1-body";
    const DEST_TIP = "dest-revision-history-tip-body";
    const SECRET = "guest-secret-for-rev-rollback";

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
    await inner.write(clerkId, "hist.md", DEST_V1);
    await inner.write(clerkId, "hist.md", DEST_TIP);
    const head = await inner.getNoteHead(clerkId, "hist.md");
    expect(head?.currentRevisionId).toBeTruthy();
    const beforeRevisions = await inner.listRevisions(clerkId, head!.noteId);
    expect(beforeRevisions.length).toBeGreaterThanOrEqual(2);
    const priorById = new Map(
      beforeRevisions.map((r) => [r.revisionId, r.markdown]),
    );
    for (const markdown of priorById.values()) {
      expect(markdown).not.toBeNull();
      expect(isEncryptedNoteEnvelope(markdown!)).toBe(false);
    }

    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    // Full IndexedDB API (incl. revision patch) so seal encrypts revision history;
    // fail only on the guest import create-only write so rollback must unwind sealed revisions.
    const failingStorage = new Proxy(inner, {
      get(target, prop, receiver) {
        if (prop === "writeCreateOnly") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_after_dest_seal");
            }
            return target.writeCreateOnly(userId, path, content);
          };
        }
        if (prop === "write") {
          return async (userId: string, path: string, content: string) => {
            if (userId === clerkId && path === "import-me.md") {
              throw new Error("forced_import_fail_after_dest_seal");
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
        guestPassphrase: guestPass,
        storage: failingStorage as unknown as typeof inner,
        baseStorage: ls,
      }),
    ).rejects.toBeInstanceOf(EncryptedGuestAdoptionError);

    expect(await inner.read(clerkId, "import-me.md")).toBeNull();
    expect(await inner.read(clerkId, "hist.md")).toBe(DEST_TIP);
    expect(isEncryptedNoteEnvelope((await inner.read(clerkId, "hist.md"))!)).toBe(
      false,
    );
    expect(readWrappedVaultKey(clerkDriver)).toBeNull();
    expect(readVaultEncryptionEnabled(clerkDriver)).toBe(false);

    const afterHead = await inner.getNoteHead(clerkId, "hist.md");
    const afterRevisions = await inner.listRevisions(clerkId, afterHead!.noteId);
    expect(afterRevisions.length).toBe(beforeRevisions.length);
    for (const revision of afterRevisions) {
      expect(revision.markdown).not.toBeNull();
      expect(isEncryptedNoteEnvelope(revision.markdown!)).toBe(false);
      const prior = priorById.get(revision.revisionId);
      expect(prior).toBeDefined();
      expect(revision.markdown).toBe(prior!);
    }
    const tip = afterRevisions.find(
      (r) => r.revisionId === afterHead!.currentRevisionId,
    );
    expect(tip?.markdown).toBe(DEST_TIP);
  });

  test("P2 A2: empty and 1-character notes adopt into encrypted destination", async () => {
    const guestId = "local-guest:short-notes";
    const clerkId = "user_clerk_short";
    const destPass = "dest-short-pass";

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
    await inner.write(guestId, "empty.md", "");
    await inner.write(guestId, "char-v.md", "v");
    await inner.write(guestId, "char-a.md", "a");
    await inner.write(guestId, "char-1.md", "1");

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      destinationPassphrase: destPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(4);

    const unlocked = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(destPass);
    const cases: Array<[string, string]> = [
      ["empty.md", ""],
      ["char-v.md", "v"],
      ["char-a.md", "a"],
      ["char-1.md", "1"],
    ];
    for (const [path, plaintext] of cases) {
      const raw = await readRawVaultBlob(inner, clerkId, path);
      expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
      expect(raw).not.toBe(plaintext);
      await verifyAdoptedNoteRawSealedUnderDestination({
        storage: inner,
        clerkUserId: clerkId,
        guestUserId: guestId,
        path,
        plaintext,
        destinationSession: unlocked,
      });
      const readable = new EncryptedVaultStorage(
        inner,
        buildVaultCryptoAccess(unlocked),
      );
      expect(await readable.read(clerkId, path)).toBe(plaintext);
    }
  });

  test("P3: passphrases with leading/trailing spaces work in encrypted adoption", async () => {
    const guestId = "local-guest:spaced-pass";
    const clerkId = "user_clerk_spaced";
    const guestPass = "  spaced-guest-pass  ";
    const SECRET = "SPACED_PASSPHRASE_SECRET";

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
    await guestStorage.write(guestId, "spaced.md", SECRET);
    guestSession.lock();

    await bindAccountScope({ userId: clerkId, rememberedUserId: clerkId });

    // Trimmed passphrase must NOT unlock the guest wrap.
    await expect(
      adoptEncryptedLocalGuestVaultOnSignIn({
        guestUserId: guestId,
        clerkUserId: clerkId,
        consent: "adopt_encrypted",
        guestPassphrase: guestPass.trim(),
        storage: inner,
        baseStorage: ls,
      }),
    ).rejects.toMatchObject({ code: "guest_decrypt_failed" });

    const result = await adoptEncryptedLocalGuestVaultOnSignIn({
      guestUserId: guestId,
      clerkUserId: clerkId,
      consent: "adopt_encrypted",
      guestPassphrase: guestPass,
      storage: inner,
      baseStorage: ls,
    });
    expect(result.notesImported).toBe(1);

    const clerkDriver = getAccountScopedStorageDriver(clerkId)!;
    const unlocked = new VaultKeySession(clerkDriver);
    resetVaultKeySessionForTests(unlocked);
    await unlocked.unlock(guestPass);
    await verifyAdoptedNoteRawSealedUnderDestination({
      storage: inner,
      clerkUserId: clerkId,
      guestUserId: guestId,
      path: "spaced.md",
      plaintext: SECRET,
      destinationSession: unlocked,
    });
  });
});
