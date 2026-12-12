/**
 * REPRO / regression: bump agent-audit IndexedDB to v2 and scrub legacy
 * plaintext previousContent / nextContent on upgrade without dropping revision refs.
 */
import { describe, expect, test } from "bun:test";
import { indexedDB } from "fake-indexeddb";
import {
  AGENT_AUDIT_IDB_STORE,
  AGENT_AUDIT_IDB_VERSION,
  AgentEditAuditIndexedDb,
} from "./agent-audit-indexeddb";

const userId = "audit-migrate-user";
const SECRET_BEFORE = "LEGACY_PLAINTEXT_BEFORE_token_zz91";
const SECRET_AFTER = "LEGACY_PLAINTEXT_AFTER_token_aa17";

async function openRaw(
  dbName: string,
  version: number,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(AGENT_AUDIT_IDB_STORE)) {
        const store = db.createObjectStore(AGENT_AUDIT_IDB_STORE, {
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
}

async function dumpRawRows(dbName: string): Promise<unknown[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const tx = db.transaction(AGENT_AUDIT_IDB_STORE, "readonly");
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = tx.objectStore(AGENT_AUDIT_IDB_STORE).getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
    });
    return rows;
  } finally {
    db.close();
  }
}

describe("agent audit IndexedDB v2 plaintext scrub", () => {
  test("schema version is at least 2", () => {
    expect(AGENT_AUDIT_IDB_VERSION).toBeGreaterThanOrEqual(2);
  });

  test("REPRO/regression: upgrading v1→v2 strips plaintext while keeping revision refs", async () => {
    const dbName = `agentmem-agent-audit-migrate-${crypto.randomUUID()}`;
    const legacyId = crypto.randomUUID();
    const beforeRevisionId = crypto.randomUUID();
    const afterRevisionId = crypto.randomUUID();
    const noteId = crypto.randomUUID();

    // Seed a v1 database with plaintext bodies (pre-#79 disk rows).
    const v1 = await openRaw(dbName, 1);
    await new Promise<void>((resolve, reject) => {
      const tx = v1.transaction(AGENT_AUDIT_IDB_STORE, "readwrite");
      tx.objectStore(AGENT_AUDIT_IDB_STORE).put({
        id: legacyId,
        userId,
        threadId: "t1",
        toolCallId: "legacy-tool",
        toolName: "vault_write",
        path: "legacy.md",
        reason: "old",
        previousContent: SECRET_BEFORE,
        nextContent: SECRET_AFTER,
        beforeRevisionId,
        afterRevisionId,
        noteId,
        diffSummary: "1 line(s) differ",
        approvalStatus: "not_required",
        executionStatus: "succeeded",
        failureMessage: null,
        createdAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    v1.close();

    const beforeUpgrade = JSON.stringify(await dumpRawRows(dbName));
    expect(beforeUpgrade).toContain(SECRET_BEFORE);
    expect(beforeUpgrade).toContain(SECRET_AFTER);

    // Opening at current schema version must migrate.
    const store = new AgentEditAuditIndexedDb(indexedDB, dbName);
    const loaded = await store.getById(userId, legacyId);
    expect(loaded).not.toBeNull();
    expect(loaded!.beforeRevisionId).toBe(beforeRevisionId);
    expect(loaded!.afterRevisionId).toBe(afterRevisionId);
    expect(loaded!.noteId).toBe(noteId);
    expect(loaded!.previousContent).toBeUndefined();
    expect(loaded!.nextContent).toBeUndefined();

    const afterUpgrade = JSON.stringify(await dumpRawRows(dbName));
    expect(afterUpgrade).not.toContain(SECRET_BEFORE);
    expect(afterUpgrade).not.toContain(SECRET_AFTER);
    expect(afterUpgrade).toContain(beforeRevisionId);
    expect(afterUpgrade).toContain(afterRevisionId);
    expect(afterUpgrade).toContain(noteId);
  });
});
