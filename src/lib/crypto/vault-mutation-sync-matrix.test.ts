import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import {
  VaultKeySession,
  resetVaultKeySessionForTests,
} from "./vault-session";
import {
  getVaultLockEpoch,
  resetVaultLockEpochForTests,
} from "./vault-session-lock";
import {
  applyVaultSessionSyncMessage,
  broadcastVaultSessionSync,
  resetVaultSessionSyncForTests,
} from "./vault-session-sync";
import { testVaultSessionSyncMessage } from "./vault-session-sync-helpers";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import {
  MemoryVaultEncryptionSettingsStorage,
  setVaultEncryptionSettingsStorage,
} from "@/lib/vault/encryption-settings-storage";
import { EncryptionPolicyVaultStorage } from "@/lib/vault/server/encryption-policy-storage";
import { HostedPlaintextVaultWriteError } from "@/lib/vault/server/vault-encryption-errors";
import { InMemoryVaultStorage } from "@/lib/vault/memory-storage";
import { reencryptAllEnvelopesForNewKey } from "./note-migration";
import { isEncryptedNoteEnvelope } from "./note-envelope";

function installSharedLocalStorage() {
  const driver = new Map<string, string>();
  const ls = {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: ls,
    configurable: true,
    writable: true,
  });
  return ls;
}

describe("vault mutation policy matrix", () => {
  const userId = "matrix-user";

  beforeEach(() => {
    resetVaultLockEpochForTests();
    resetVaultSessionSyncForTests();
    setVaultEncryptionSettingsStorage(new MemoryVaultEncryptionSettingsStorage());
  });

  test.each([
    {
      mutation: "write",
      run: async (policy: EncryptionPolicyVaultStorage) => {
        await expect(policy.write(userId, "n.md", "plain")).rejects.toThrow(
          HostedPlaintextVaultWriteError,
        );
      },
    },
    {
      mutation: "restore",
      run: async (policy: EncryptionPolicyVaultStorage, inner: InMemoryVaultStorage) => {
        await inner.write(userId, "n.md", "v1");
        const rev = (await inner.listRevisions(
          userId,
          (await inner.getNoteHead(userId, "n.md"))!.noteId,
        ))[0]!;
        await expect(policy.restoreRevision(userId, rev.revisionId)).rejects.toThrow(
          HostedPlaintextVaultWriteError,
        );
      },
    },
  ])("hosted $mutation enforces ciphertext policy", async ({ run }) => {
    const settings = new MemoryVaultEncryptionSettingsStorage();
    setVaultEncryptionSettingsStorage(settings);
    await settings.setAtRestEncryptionEnabled(userId, true);
    const inner = new InMemoryVaultStorage();
    const policy = new EncryptionPolicyVaultStorage(inner, userId);
    await run(policy, inner);
  });

  test.each([
    { label: "delete", op: (s: EncryptedVaultStorage) => s.delete(userId, "m.md") },
    {
      label: "move",
      op: async (s: EncryptedVaultStorage) => {
        await s.write(userId, "from.md", "body");
        await s.moveNote(userId, "from.md", "to.md");
      },
    },
    {
      label: "restore",
      op: async (s: EncryptedVaultStorage) => {
        await s.write(userId, "r.md", "one");
        await s.write(userId, "r.md", "two");
        const head = await s.getNoteHead(userId, "r.md");
        const revs = await s.listRevisions(userId, head!.noteId);
        await s.restoreRevision(userId, revs[0]!.revisionId);
      },
    },
    {
      label: "rotation-reencrypt",
      op: async (s: EncryptedVaultStorage, session: VaultKeySession, inner: IndexedDbVaultStorage) => {
        const rot = await session.rotateVaultKey({
          currentPassphrase: "pw",
          newPassphrase: "pw2",
          acknowledgedLockout: true,
        });
        await reencryptAllEnvelopesForNewKey({
          storage: s,
          userId,
          paths: ["m.md"],
          oldVaultKey: rot.previousVaultKey,
          oldKeyId: rot.previousKeyId,
          newSession: rot.newSession,
        });
        rot.previousVaultKey.fill(0);
      },
    },
    {
      label: "rotation-revert",
      op: async (s: EncryptedVaultStorage, session: VaultKeySession) => {
        const rot = await session.rotateVaultKey({
          currentPassphrase: "pw",
          newPassphrase: "pw2",
          acknowledgedLockout: true,
        });
        await reencryptAllEnvelopesForNewKey({
          storage: s,
          userId,
          paths: ["m.md"],
          oldVaultKey: rot.previousVaultKey,
          oldKeyId: rot.previousKeyId,
          newSession: rot.newSession,
        });
        rot.previousVaultKey.fill(0);
        await session.cancelVaultKeyRotation({
          userId,
          storage: s,
          activePassphrase: "pw",
          rotationPassphrase: "pw2",
        });
      },
    },
  ])("local $label leaves ciphertext at rest when encryption enabled", async ({ op }) => {
    const ls = installSharedLocalStorage();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    await storage.write(userId, "m.md", "seed");
    await op(storage, session, inner);
    const raw = await inner.read(userId, "m.md");
    if (raw) {
      expect(isEncryptedNoteEnvelope(raw)).toBe(true);
    }
  });
});

describe("cross-tab vault session sync matrix", () => {
  beforeEach(() => {
    resetVaultLockEpochForTests();
    resetVaultSessionSyncForTests();
    installSharedLocalStorage();
  });

  test.each([
    { type: "lock" as const, expectEpochAdvance: true },
    { type: "rotation_completed" as const, expectEpochAdvance: true },
    { type: "passphrase_changed" as const, expectEpochAdvance: true },
    { type: "encryption_enabled" as const, expectEpochAdvance: true },
    { type: "encryption_disabled" as const, expectEpochAdvance: true },
  ])("epoch advances on peer $type", ({ type, expectEpochAdvance }) => {
    const epochBefore = getVaultLockEpoch();
    applyVaultSessionSyncMessage(testVaultSessionSyncMessage(type));
    if (expectEpochAdvance) {
      expect(getVaultLockEpoch()).toBeGreaterThan(epochBefore);
    } else {
      expect(getVaultLockEpoch()).toBe(epochBefore);
    }
  });

  test("peer unlocked does not advance lock epoch (avoid editor remount)", () => {
    const epochBefore = getVaultLockEpoch();
    applyVaultSessionSyncMessage(testVaultSessionSyncMessage("unlocked"));
    expect(getVaultLockEpoch()).toBe(epochBefore);
  });

  test("unlock does not publish lock epoch to storage (peers adopt only real lock events)", async () => {
    const ls = installSharedLocalStorage();
    const tabA = new VaultKeySession(ls);
    const tabB = new VaultKeySession(ls);
    resetVaultKeySessionForTests(tabB);
    await tabA.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
    tabB.lock();
    const epochAfterLock = getVaultLockEpoch();
    const storageEpochAfterLock = ls.getItem("0xmem.vault.lock-epoch");

    await tabA.unlock("pw");
    expect(getVaultLockEpoch()).toBeGreaterThan(epochAfterLock);
    expect(ls.getItem("0xmem.vault.lock-epoch")).toBe(storageEpochAfterLock);

    const parsed = JSON.parse(ls.getItem("0xmem.vault.session-sync")!) as ReturnType<
      typeof testVaultSessionSyncMessage
    >;
    const epochOnPeer = getVaultLockEpoch();
    applyVaultSessionSyncMessage({
      ...parsed,
      tabId: "simulated-peer-tab",
      id: `sim-${parsed.id}`,
    });
    expect(getVaultLockEpoch()).toBe(epochOnPeer);
    expect(tabB.getUnlocked()).toBeNull();
  });
});