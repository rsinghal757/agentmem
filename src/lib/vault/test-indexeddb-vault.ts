import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { IndexedDbVaultStorage } from "./indexeddb-storage";

/** Isolated vault DB name so parallel tests do not contend on `agentmem-vault`. */
export function createTestIndexedDbVaultStorage(
  factory: Pick<IDBFactory, "open"> = indexedDB,
): IndexedDbVaultStorage {
  return new IndexedDbVaultStorage(factory, `agentmem-vault-test-${randomUUID()}`);
}