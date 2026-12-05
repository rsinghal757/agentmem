import { indexedDB } from "fake-indexeddb";

if (typeof globalThis.indexedDB === "undefined") {
  globalThis.indexedDB = indexedDB as IDBFactory;
}