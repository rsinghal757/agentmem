import { beforeEach, describe, expect, it } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  EncryptedVaultStorage,
  buildVaultCryptoAccess,
} from "@/lib/crypto/encrypted-vault-storage";
import {
  VaultKeySession,
  VaultLockedError,
  resetVaultKeySessionForTests,
} from "@/lib/crypto/vault-session";
import { createTestIndexedDbVaultStorage } from "@/lib/vault/test-indexeddb-vault";
import { setClientVaultStorage } from "@/lib/vault/client/local-storage";
import type { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import {
  AGENT_AUDIT_IDB_NAME,
  AGENT_AUDIT_IDB_STORE,
  AgentEditAuditIndexedDb,
  setAgentEditAuditStore,
} from "@/lib/vault/agent-audit-indexeddb";
import { DEFAULT_AGENT_SETTINGS } from "./permissions/defaults";
import { executeApprovedLocalVaultTool } from "./client-vault-tool-handler";
import { resetToolCallExecutionClaims } from "./approval-reconciliation";
import {
  canUndoAgentEdit,
  resolveAgentEditContents,
  undoAgentEdit,
} from "./agent-edit-audit";

const userId = "audit-enc-user";
const SECRET_BEFORE = "# SecretBeforeToken\n\nUNIQUE_PLAINTEXT_BEFORE_xyz42\n";
const SECRET_AFTER = "# SecretAfterToken\n\nUNIQUE_PLAINTEXT_AFTER_abc99\n";

function installLocalStorageDriver(): Map<string, string> {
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
  return driver;
}

async function dumpRawAgentAuditStoreJson(
  factory: Pick<IDBFactory, "open"> = indexedDB,
): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(AGENT_AUDIT_IDB_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Failed to open agent audit IDB"));
  });
  try {
    if (!db.objectStoreNames.contains(AGENT_AUDIT_IDB_STORE)) {
      return "[]";
    }
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readonly");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = tx.objectStore(AGENT_AUDIT_IDB_STORE).getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () =>
        reject(request.error ?? new Error("Failed to read agent audit rows"));
    });
    return JSON.stringify(rows);
  } finally {
    db.close();
  }
}

describe("agent audit encryption (P0-2)", () => {
  let session: VaultKeySession;
  let storage: EncryptedVaultStorage;
  let auditStore: AgentEditAuditIndexedDb;

  beforeEach(async () => {
    const driver = installLocalStorageDriver();
    const ls = {
      getItem: (k: string) => driver.get(k) ?? null,
      setItem: (k: string, v: string) => void driver.set(k, v),
      removeItem: (k: string) => void driver.delete(k),
    };
    session = new VaultKeySession(ls);
    resetVaultKeySessionForTests(session);
    resetToolCallExecutionClaims();

    const inner = createTestIndexedDbVaultStorage(indexedDB);
    await inner.clear();
    storage = new EncryptedVaultStorage(inner, buildVaultCryptoAccess(session));
    await session.enableEncryption({
      passphrase: "audit-enc-pw",
      acknowledgedLockout: true,
    });
    await storage.prepareEncryptionAtRest(userId);

    auditStore = new AgentEditAuditIndexedDb(indexedDB);
    setAgentEditAuditStore(auditStore);
    await auditStore.clearUser(userId);

    setClientVaultStorage(storage as unknown as IndexedDbVaultStorage);
  });

  it("raw agent audit IDB contains zero plaintext note Markdown after mutation", async () => {
    await storage.write(userId, "secret.md", SECRET_BEFORE);
    const head = await storage.getNoteHead(userId, "secret.md");

    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local:audit-enc",
      threadId: "t-enc",
      toolCallId: "write-enc-1",
      toolName: "vault_write",
      input: {
        path: "secret.md",
        content: SECRET_AFTER,
        reason: "encrypted-audit-regression",
        expectedRevisionId: head?.currentRevisionId ?? null,
      },
      permissionPolicy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        requireApprovalForWriteOnExisting: false,
      },
      contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      addToolOutput: () => {},
    });

    const rows = await auditStore.listForUser(userId, 10);
    expect(rows.length).toBeGreaterThan(0);
    const entry = rows[0]!;
    expect(entry.path).toBe("secret.md");
    expect(entry.executionStatus).toBe("succeeded");
    expect(entry.beforeRevisionId).toBeTruthy();
    expect(entry.afterRevisionId).toBeTruthy();
    expect(entry.beforeRevisionId).not.toBe(entry.afterRevisionId);

    const rawDump = await dumpRawAgentAuditStoreJson(indexedDB);
    expect(rawDump).not.toContain("UNIQUE_PLAINTEXT_BEFORE_xyz42");
    expect(rawDump).not.toContain("UNIQUE_PLAINTEXT_AFTER_abc99");
    expect(rawDump).not.toContain("SecretBeforeToken");
    expect(rawDump).not.toContain("SecretAfterToken");
    expect(rawDump).not.toContain('"previousContent"');
    expect(rawDump).not.toContain('"nextContent"');
  });

  it("audit resolve + undo work through encrypted storage when unlocked", async () => {
    await storage.write(userId, "secret.md", SECRET_BEFORE);
    const head = await storage.getNoteHead(userId, "secret.md");

    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local:audit-enc",
      threadId: "t-enc",
      toolCallId: "write-enc-2",
      toolName: "vault_write",
      input: {
        path: "secret.md",
        content: SECRET_AFTER,
        reason: "resolve-when-unlocked",
        expectedRevisionId: head?.currentRevisionId ?? null,
      },
      permissionPolicy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        requireApprovalForWriteOnExisting: false,
      },
      contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      addToolOutput: () => {},
    });

    const entry = (await auditStore.listForUser(userId, 1))[0]!;
    expect(canUndoAgentEdit(entry)).toBe(true);

    const resolved = await resolveAgentEditContents(entry, storage, userId);
    expect(resolved.status).toBe("resolved");
    if (resolved.status !== "resolved") {
      throw new Error("expected resolved");
    }
    expect(resolved.previous).toBe(SECRET_BEFORE);
    expect(resolved.next).toBe(SECRET_AFTER);

    expect(await storage.read(userId, "secret.md")).toBe(SECRET_AFTER);
    await undoAgentEdit(entry, storage, userId);
    expect(await storage.read(userId, "secret.md")).toBe(SECRET_BEFORE);
  });

  it("audit resolution fails closed when the vault is locked", async () => {
    await storage.write(userId, "secret.md", SECRET_BEFORE);
    const head = await storage.getNoteHead(userId, "secret.md");

    await executeApprovedLocalVaultTool({
      userId,
      vaultCacheKey: "local:audit-enc",
      threadId: "t-enc",
      toolCallId: "write-enc-3",
      toolName: "vault_write",
      input: {
        path: "secret.md",
        content: SECRET_AFTER,
        reason: "fail-closed-when-locked",
        expectedRevisionId: head?.currentRevisionId ?? null,
      },
      permissionPolicy: {
        ...DEFAULT_AGENT_SETTINGS.policy,
        requireApprovalForWriteOnExisting: false,
      },
      contextDisclosure: DEFAULT_AGENT_SETTINGS.contextDisclosure,
      addToolOutput: () => {},
    });

    const entry = (await auditStore.listForUser(userId, 1))[0]!;
    session.lock();

    const resolved = await resolveAgentEditContents(entry, storage, userId);
    expect(resolved.status).toBe("locked");
    if (resolved.status === "resolved") {
      expect(resolved.previous).toBeNull();
      expect(resolved.next).toBeNull();
    }

    await expect(undoAgentEdit(entry, storage, userId)).rejects.toBeInstanceOf(
      VaultLockedError,
    );

    const rawDump = await dumpRawAgentAuditStoreJson(indexedDB);
    expect(rawDump).not.toContain("UNIQUE_PLAINTEXT_BEFORE_xyz42");
    expect(rawDump).not.toContain("UNIQUE_PLAINTEXT_AFTER_abc99");
  });

  it("legacy plaintext audit rows do not crash resolve helpers", async () => {
    const legacy = {
      id: crypto.randomUUID(),
      userId,
      threadId: null,
      toolCallId: "legacy-1",
      toolName: "vault_write" as const,
      path: "legacy.md",
      reason: "old",
      previousContent: "legacy-before\n",
      nextContent: "legacy-after\n",
      beforeRevisionId: null,
      afterRevisionId: null,
      noteId: null,
      diffSummary: "1 line(s) differ",
      approvalStatus: "not_required" as const,
      executionStatus: "succeeded" as const,
      failureMessage: null,
      createdAt: Date.now(),
    };
    // Bypass sanitize by writing through a raw put once (simulates pre-fix rows).
    // Open at the current schema version so parallel suites that already bumped
    // agentmem-agent-audit past v1 do not hit VersionError.
    const { AGENT_AUDIT_IDB_VERSION } = await import(
      "@/lib/vault/agent-audit-indexeddb"
    );
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(AGENT_AUDIT_IDB_NAME, AGENT_AUDIT_IDB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(AGENT_AUDIT_IDB_STORE)) {
          const store = database.createObjectStore(AGENT_AUDIT_IDB_STORE, {
            keyPath: "id",
          });
          store.createIndex("by_user_created", ["userId", "createdAt"], {
            unique: false,
          });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readwrite");
      tx.objectStore(AGENT_AUDIT_IDB_STORE).put(legacy);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();

    const loaded = await auditStore.getById(userId, legacy.id);
    expect(loaded).not.toBeNull();
    // Readers sanitize on load; resolve helpers must tolerate legacy or scrubbed rows.
    const resolved = await resolveAgentEditContents(loaded!, storage, userId);
    expect(resolved.status === "resolved" || resolved.status === "unavailable").toBe(
      true,
    );
  });
});
