import { beforeEach, describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import { EncryptedVaultStorage, buildVaultCryptoAccess } from "./encrypted-vault-storage";
import { VaultKeySession, resetVaultKeySessionForTests } from "./vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { isEncryptedNoteEnvelope } from "./note-envelope";
import { readVaultEncryptionEnabled, readWrappedVaultKey } from "./vault-key-storage";
import { resetVaultKeyMutationLockForTests } from "./vault-crypto-setup-lock";

const userId = "pref-seq-user";

type Step = "enable" | "disable" | "unlock" | "write";

function lsDriver() {
  const driver = new Map<string, string>();
  const ls = {
    getItem: (k: string) => driver.get(k) ?? null,
    setItem: (k: string, v: string) => void driver.set(k, v),
    removeItem: (k: string) => void driver.delete(k),
  };
  return ls;
}

async function runSteps(
  ls: ReturnType<typeof lsDriver>,
  session: VaultKeySession,
  storage: EncryptedVaultStorage,
  inner: Awaited<ReturnType<typeof createTestIndexedDbVaultStorage>>,
  steps: Step[],
): Promise<void> {
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    const path = `note-${i}.md`;
    switch (step) {
      case "enable":
        await session.enableEncryption({ passphrase: "pw", acknowledgedLockout: true });
        expect(session.isEncryptionEnabled()).toBe(true);
        expect(readVaultEncryptionEnabled(ls)).toBe(true);
        break;
      case "disable":
        session.disableEncryptionPreference();
        expect(session.isEncryptionEnabled()).toBe(false);
        break;
      case "unlock":
        await session.unlock("pw");
        break;
      case "write": {
        const body = `body-${i}`;
        await storage.write(userId, path, body);
        const raw = await inner.read(userId, path);
        expect(raw).not.toBeNull();
        const encrypted = session.isEncryptionEnabled() && isEncryptedNoteEnvelope(raw!);
        const plaintext = !session.isEncryptionEnabled() && !isEncryptedNoteEnvelope(raw!);
        expect(encrypted || plaintext).toBe(true);
        if (session.isEncryptionEnabled()) {
          expect(await storage.read(userId, path)).toBe(body);
        }
        break;
      }
    }
  }
}

describe("encryption preference sequences", () => {
  beforeEach(() => {
    resetVaultKeyMutationLockForTests();
  });

  test("enable → disable → enable encrypts writes again", async () => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));

    await runSteps(ls, session, storage, inner, ["enable", "write", "disable", "enable", "write"]);
    expect(readWrappedVaultKey(ls)).not.toBeNull();
    expect(readVaultEncryptionEnabled(ls)).toBe(true);
    session.lock();
    await session.unlock("pw");
    expect(await storage.read(userId, "note-4.md")).toBe("body-4");
  });

  test.each([
    { steps: ["enable", "disable", "enable", "write"] as Step[] },
    { steps: ["enable", "disable", "unlock", "write"] as Step[] },
    { steps: ["enable", "write", "disable", "write"] as Step[] },
    { steps: ["enable", "disable", "enable", "unlock", "write"] as Step[] },
  ])("sequence $steps keeps preference aligned with write mode", async ({ steps }) => {
    const ls = lsDriver();
    const session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    const storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await runSteps(ls, session, storage, inner, steps);
  });
});