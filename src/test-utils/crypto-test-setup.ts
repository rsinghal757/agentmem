import {
  IDBKeyRange as FakeIDBKeyRange,
  indexedDB as fakeIndexedDb,
} from "fake-indexeddb";
import { setPbkdf2IterationsOverrideForTests } from "@/lib/crypto/constants";

/** Keep `CI=true bun test` fast while production default remains >= 600k. */
setPbkdf2IterationsOverrideForTests(2_000);

if (typeof globalThis.indexedDB === "undefined") {
  globalThis.indexedDB = fakeIndexedDb;
}

if (typeof globalThis.IDBKeyRange === "undefined") {
  globalThis.IDBKeyRange = FakeIDBKeyRange;
}
