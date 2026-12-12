/**
 * Item 4 regression: interrupted hosted V1→V2 resealing must be resumable and
 * idempotent at every stage — partial notes, partial revisions, post-data
 * pre-metadata flip, and concurrent/retried reseal calls.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "crypto";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import {
  countV1EnvelopesAtRest,
  resetV1UpgradeHooksForTests,
  setBeforeSchemaFlipHookForTests,
  setBeforeV1HeadUpgradeHookForTests,
  setBeforeV1RevisionUpgradeHookForTests,
  upgradeV1EnvelopesToV2,
} from "./note-migration";
import {
  HostedV2ResealConflictError,
  resealHostedHeadToV2,
  writeHostedEncryptedNote,
} from "./hosted-vault-transport";
import {
  encryptNoteContent,
  isEncryptedNoteEnvelope,
  peekEnvelopeCipherVersion,
  decryptNoteContent,
} from "./note-envelope";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
  type UnlockedVaultSession,
} from "./vault-session";
import { setPbkdf2IterationsOverrideForTests } from "./constants";
import type { RevisionCapableVaultStorage } from "@/types/vault";
import { compareAndSetRawRevisionMarkdown } from "./vault-raw-blob-cas";

function memoryDriver() {
  const store = new Map<string, string>();
  return {
    store,
    driver: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
  };
}

async function unlockSession(): Promise<{
  session: VaultKeySession;
  unlocked: UnlockedVaultSession;
}> {
  const { driver } = memoryDriver();
  const session = new VaultKeySession(driver);
  await session.enableEncryption({
    passphrase: "reseal-recovery-passphrase",
    acknowledgedLockout: true,
  });
  return { session, unlocked: session.requireUnlocked() };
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

describe("Item 4: recoverable interrupted hosted V1→V2 resealing", () => {
  beforeEach(() => {
    setPbkdf2IterationsOverrideForTests(1_000);
    resetVaultKeySessionForTests(null);
    resetV1UpgradeHooksForTests();
  });

  afterEach(() => {
    resetV1UpgradeHooksForTests();
    setPbkdf2IterationsOverrideForTests(null);
  });

  test("writeHostedEncryptedNote leaves 100% readable v2 (happy path)", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `happy-${randomUUID()}`;
    await writeHostedEncryptedNote({
      storage: storage as RevisionCapableVaultStorage,
      session: unlocked,
      userId,
      path: "notes/a.md",
      plaintext: "alpha body",
    });
    const raw = await storage.read(userId, "notes/a.md");
    expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
    const head = await storage.getNoteHead(userId, "notes/a.md");
    const rev = await storage.getRevision(userId, head!.currentRevisionId!);
    expect(peekEnvelopeCipherVersion(rev!.markdown)).toBe(2);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "notes/a.md",
        envelope: raw!,
        noteId: head!.noteId,
        revisionId: head!.currentRevisionId!,
      }),
    ).toBe("alpha body");
  });

  test("resealHostedHeadToV2 is idempotent when already v2 (no double-encrypt)", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `idem-${randomUUID()}`;
    const { noteId, revisionId, placeholder } = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "notes/idem.md",
      plaintext: "once",
    });

    const first = await resealHostedHeadToV2({
      storage,
      session: unlocked,
      userId,
      path: "notes/idem.md",
      plaintext: "once",
      noteId,
      revisionId,
      expectedPlaceholder: placeholder,
    });
    expect(peekEnvelopeCipherVersion(first)).toBe(2);

    // Retry with the stale v1 placeholder expectation — must succeed idempotently.
    const second = await resealHostedHeadToV2({
      storage,
      session: unlocked,
      userId,
      path: "notes/idem.md",
      plaintext: "once",
      noteId,
      revisionId,
      expectedPlaceholder: placeholder,
    });
    expect(peekEnvelopeCipherVersion(second)).toBe(2);
    expect(second).toBe(first);

    const raw = await storage.read(userId, "notes/idem.md");
    // Single envelope prefix — never nested double-encrypt.
    expect(raw!.startsWith("0xmem:enc:v1:")).toBe(true);
    expect(raw!.indexOf("0xmem:enc:v1:", 1)).toBe(-1);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "notes/idem.md",
        envelope: raw!,
        noteId,
        revisionId,
      }),
    ).toBe("once");
  });

  test("asymmetric interrupt (revision v2, note v1) heals on resume", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `asym-${randomUUID()}`;
    const { noteId, revisionId, placeholder } = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "notes/asym.md",
      plaintext: "torn",
    });

    const envelopeV2 = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path: "notes/asym.md",
      plaintext: "torn",
      noteId,
      revisionId,
    });
    // Simulate sequential interrupt: revision sealed, note still v1.
    const revOutcome = await compareAndSetRawRevisionMarkdown(
      storage,
      userId,
      revisionId,
      placeholder,
      envelopeV2,
    );
    expect(revOutcome).toBe("written");
    expect(peekEnvelopeCipherVersion((await storage.read(userId, "notes/asym.md"))!)).toBe(1);
    expect(
      peekEnvelopeCipherVersion(
        (await storage.getRevision(userId, revisionId))!.markdown,
      ),
    ).toBe(2);

    const recovered = await resealHostedHeadToV2({
      storage,
      session: unlocked,
      userId,
      path: "notes/asym.md",
      plaintext: "torn",
      noteId,
      revisionId,
      expectedPlaceholder: placeholder,
    });
    expect(peekEnvelopeCipherVersion(recovered)).toBe(2);
    expect(peekEnvelopeCipherVersion((await storage.read(userId, "notes/asym.md"))!)).toBe(2);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "notes/asym.md",
        envelope: (await storage.read(userId, "notes/asym.md"))!,
        noteId,
        revisionId,
      }),
    ).toBe("torn");
  });

  test("partial notes interrupt → resume upgrades remaining heads to readable v2", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `partial-notes-${randomUUID()}`;

    for (const name of ["a.md", "b.md", "c.md"]) {
      await writeV1Placeholder({
        storage,
        unlocked,
        userId,
        path: `notes/${name}`,
        plaintext: `body-${name}`,
      });
    }
    expect((await countV1EnvelopesAtRest(storage, userId)).heads).toBe(3);

    const interrupted = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
      interruptAfterUpgradesForTests: 1,
    });
    expect(interrupted.complete).toBe(false);
    expect(interrupted.upgraded).toBe(1);
    expect(interrupted.remainingV1).toBeGreaterThan(0);

    const resumed = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
    });
    expect(resumed.complete).toBe(true);
    expect(resumed.dataComplete).toBe(true);
    expect((await countV1EnvelopesAtRest(storage, userId)).total).toBe(0);

    for (const name of ["a.md", "b.md", "c.md"]) {
      const raw = await storage.read(userId, `notes/${name}`);
      expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
      const head = await storage.getNoteHead(userId, `notes/${name}`);
      expect(
        await decryptNoteContent({
          vaultKey: unlocked.vaultKey,
          userId,
          path: `notes/${name}`,
          envelope: raw!,
          noteId: head!.noteId,
          revisionId: head!.currentRevisionId!,
        }),
      ).toBe(`body-${name}`);
    }
  });

  test("partial revisions interrupt → resume seals leftover revision history to v2", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `partial-revs-${randomUUID()}`;

    // Create a note then append an older orphan-style v1 revision sibling by
    // writing a second note and leaving both tip+history as v1.
    const first = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "notes/hist.md",
      plaintext: "v1",
    });
    // Second write creates a new revision; force both tip blobs back to v1 for the test.
    await storage.write(userId, "notes/hist.md", "plain-temp");
    const head = await storage.getNoteHead(userId, "notes/hist.md");
    const v1Tip = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path: "notes/hist.md",
      plaintext: "v2-body",
    });
    await storage.compareAndSetNoteAndRevision(
      userId,
      "notes/hist.md",
      head!.currentRevisionId!,
      "plain-temp",
      v1Tip,
    );
    // Also leave the original revision as v1 (already is).
    expect(peekEnvelopeCipherVersion(first.placeholder)).toBe(1);

    let schemaFlipped = false;
    const interrupted = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
      interruptAfterUpgradesForTests: 1,
      flipEncryptionSchemaToV2: () => {
        schemaFlipped = true;
      },
    });
    expect(interrupted.complete).toBe(false);
    expect(schemaFlipped).toBe(false);

    const resumed = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
      flipEncryptionSchemaToV2: () => {
        schemaFlipped = true;
      },
    });
    expect(resumed.dataComplete).toBe(true);
    expect(resumed.complete).toBe(true);
    expect(schemaFlipped).toBe(true);
    expect((await countV1EnvelopesAtRest(storage, userId)).total).toBe(0);

    const live = await storage.read(userId, "notes/hist.md");
    expect(peekEnvelopeCipherVersion(live!)).toBe(2);
    const liveHead = await storage.getNoteHead(userId, "notes/hist.md");
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "notes/hist.md",
        envelope: live!,
        noteId: liveHead!.noteId,
        revisionId: liveHead!.currentRevisionId!,
      }),
    ).toBe("v2-body");
  });

  test("post-data pre-metadata flip interrupt → resume flips schema without re-encrypting", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `meta-flip-${randomUUID()}`;
    await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "notes/meta.md",
      plaintext: "meta-body",
    });

    let flipAttempts = 0;
    setBeforeSchemaFlipHookForTests(() => {
      flipAttempts += 1;
      if (flipAttempts === 1) {
        throw new Error("simulated_crash_before_schema_flip");
      }
    });

    let schemaVersion = 1 as number;
    await expect(
      upgradeV1EnvelopesToV2({
        storage,
        userId,
        session: unlocked,
        flipEncryptionSchemaToV2: () => {
          schemaVersion = 2;
        },
      }),
    ).rejects.toThrow("simulated_crash_before_schema_flip");

    // Data plane already v2; schema marker not flipped.
    expect((await countV1EnvelopesAtRest(storage, userId)).total).toBe(0);
    expect(schemaVersion).toBe(1);

    const resumed = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
      flipEncryptionSchemaToV2: () => {
        schemaVersion = 2;
      },
    });
    expect(resumed.upgraded).toBe(0);
    expect(resumed.dataComplete).toBe(true);
    expect(resumed.complete).toBe(true);
    expect(schemaVersion).toBe(2);

    const raw = await storage.read(userId, "notes/meta.md");
    expect(peekEnvelopeCipherVersion(raw!)).toBe(2);
    expect(isEncryptedNoteEnvelope(raw!)).toBe(true);
  });

  test("concurrent/retried upgrade skips already-v2 rows (never double-encrypt)", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `retry-${randomUUID()}`;
    for (const name of ["x.md", "y.md"]) {
      await writeV1Placeholder({
        storage,
        unlocked,
        userId,
        path: name,
        plaintext: name,
      });
    }

    const first = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
    });
    expect(first.complete).toBe(true);

    const second = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
    });
    expect(second.upgraded).toBe(0);
    expect(second.complete).toBe(true);

    for (const name of ["x.md", "y.md"]) {
      const raw = (await storage.read(userId, name))!;
      expect(peekEnvelopeCipherVersion(raw)).toBe(2);
      expect(raw.indexOf("0xmem:enc:v1:", 1)).toBe(-1);
    }
  });

  test("mid-head-upgrade hook interrupt still recovers on retry", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `hook-${randomUUID()}`;
    await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "a.md",
      plaintext: "a",
    });
    await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "b.md",
      plaintext: "b",
    });

    let headsSeen = 0;
    setBeforeV1HeadUpgradeHookForTests(() => {
      headsSeen += 1;
      if (headsSeen === 2) {
        throw new Error("crash_during_second_head");
      }
    });

    await expect(
      upgradeV1EnvelopesToV2({ storage, userId, session: unlocked }),
    ).rejects.toThrow("crash_during_second_head");

    setBeforeV1HeadUpgradeHookForTests(null);
    setBeforeV1RevisionUpgradeHookForTests(null);

    const resumed = await upgradeV1EnvelopesToV2({
      storage,
      userId,
      session: unlocked,
    });
    expect(resumed.complete).toBe(true);
    expect((await countV1EnvelopesAtRest(storage, userId)).total).toBe(0);
    expect(peekEnvelopeCipherVersion((await storage.read(userId, "a.md"))!)).toBe(2);
    expect(peekEnvelopeCipherVersion((await storage.read(userId, "b.md"))!)).toBe(2);
  });

  test("concurrent winner already on v2: reseal is idempotent (no clobber, no double-encrypt)", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `conflict-${randomUUID()}`;
    const { noteId, revisionId, placeholder } = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "race.md",
      plaintext: "original",
    });

    // Concurrent writer replaced the placeholder with its own v2.
    const other = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path: "race.md",
      plaintext: "concurrent",
      noteId,
      revisionId,
    });
    await storage.compareAndSetNoteAndRevision(
      userId,
      "race.md",
      revisionId,
      placeholder,
      other,
    );

    const result = await resealHostedHeadToV2({
      storage,
      session: unlocked,
      userId,
      path: "race.md",
      plaintext: "original",
      noteId,
      revisionId,
      expectedPlaceholder: placeholder,
    });
    expect(peekEnvelopeCipherVersion(result)).toBe(2);
    expect(result).toBe(other);

    // Live concurrent v2 remains readable; never nested.
    const live = (await storage.read(userId, "race.md"))!;
    expect(live.indexOf("0xmem:enc:v1:", 1)).toBe(-1);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path: "race.md",
        envelope: live,
        noteId,
        revisionId,
      }),
    ).toBe("concurrent");
  });

  test("true CAS conflict against non-v2 live content still surfaces HostedV2ResealConflictError", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `true-conflict-${randomUUID()}`;
    const { noteId, revisionId, placeholder } = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path: "race2.md",
      plaintext: "original",
    });

    // Concurrent writer left a different v1 placeholder (not yet resealed).
    const otherV1 = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path: "race2.md",
      plaintext: "other-v1",
    });
    await storage.compareAndSetNoteAndRevision(
      userId,
      "race2.md",
      revisionId,
      placeholder,
      otherV1,
    );

    await expect(
      resealHostedHeadToV2({
        storage,
        session: unlocked,
        userId,
        path: "race2.md",
        plaintext: "original",
        noteId,
        revisionId,
        expectedPlaceholder: placeholder,
      }),
    ).rejects.toBeInstanceOf(HostedV2ResealConflictError);

    expect(peekEnvelopeCipherVersion((await storage.read(userId, "race2.md"))!)).toBe(1);
  });

  test("P1 R1: asymmetric interrupt + newer V1 head rejects stale reseal (no overwrite)", async () => {
    const { unlocked } = await unlockSession();
    const storage = new InMemoryVaultStorage();
    const userId = `asym-stale-${randomUUID()}`;
    const path = "notes/asym-stale.md";
    const { noteId, revisionId, placeholder } = await writeV1Placeholder({
      storage,
      unlocked,
      userId,
      path,
      plaintext: "torn-old",
    });

    const envelopeV2 = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path,
      plaintext: "torn-old",
      noteId,
      revisionId,
    });
    // Asymmetric interrupt: tip revision already v2, note still v1.
    expect(
      await compareAndSetRawRevisionMarkdown(
        storage,
        userId,
        revisionId,
        placeholder,
        envelopeV2,
      ),
    ).toBe("written");
    expect(peekEnvelopeCipherVersion((await storage.read(userId, path))!)).toBe(1);
    expect(
      peekEnvelopeCipherVersion(
        (await storage.getRevision(userId, revisionId))!.markdown,
      ),
    ).toBe(2);

    // Newer write advances head to a new revision, landing as a V1 placeholder.
    const newerPlaintext = "newer-live-body-must-survive";
    const newerV1 = await encryptNoteContent({
      vaultKey: unlocked.vaultKey,
      keyId: unlocked.keyId,
      userId,
      path,
      plaintext: newerPlaintext,
    });
    expect(peekEnvelopeCipherVersion(newerV1)).toBe(1);
    await storage.write(userId, path, newerV1);
    const advancedHead = await storage.getNoteHead(userId, path);
    expect(advancedHead?.currentRevisionId).toBeTruthy();
    expect(advancedHead!.currentRevisionId).not.toBe(revisionId);
    expect(peekEnvelopeCipherVersion((await storage.read(userId, path))!)).toBe(1);

    // Retry reseal against the stale (interrupted) revision must reject cleanly.
    await expect(
      resealHostedHeadToV2({
        storage,
        session: unlocked,
        userId,
        path,
        plaintext: "torn-old",
        noteId,
        revisionId,
        expectedPlaceholder: placeholder,
      }),
    ).rejects.toBeInstanceOf(HostedV2ResealConflictError);

    const live = (await storage.read(userId, path))!;
    expect(peekEnvelopeCipherVersion(live)).toBe(1);
    expect(live).toBe(newerV1);
    expect(
      await decryptNoteContent({
        vaultKey: unlocked.vaultKey,
        userId,
        path,
        envelope: live,
      }),
    ).toBe(newerPlaintext);

    const stillHead = await storage.getNoteHead(userId, path);
    expect(stillHead!.currentRevisionId).toBe(advancedHead!.currentRevisionId);
  });
});
