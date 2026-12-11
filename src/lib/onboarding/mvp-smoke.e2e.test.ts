import { describe, expect, test, beforeEach } from "bun:test";
import { randomUUID } from "node:crypto";
import { indexedDB } from "fake-indexeddb";
import { strToU8, zipSync } from "fflate";
import { IndexedDbVaultStorage } from "@/lib/vault/indexeddb-storage";
import { importHostedVaultIntoLocal } from "@/lib/vault/client/import-from-hosted";
import { createStorageVaultMarkdownSource } from "@/lib/vault/client/vault-markdown-sources";
import { buildObsidianVaultZip } from "@/lib/vault/portability/export-vault-zip";
import { importMarkdownZipIntoVault } from "@/lib/vault/portability/import-zip";
import {
  completeOnboarding,
  readOnboardingRecord,
  resetOnboardingForTests,
  shouldShowOnboardingOnLoad,
} from "./onboarding-state";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("MVP local-first smoke", () => {
  const userId = `mvp-${randomUUID()}`;
  let dbName: string;

  beforeEach(() => {
    Object.assign(globalThis as object, { localStorage: memoryStorage() });
    resetOnboardingForTests();
    dbName = `agentmem-mvp-${randomUUID()}`;
  });

  test("onboard, write/search path, export zip, re-import without clobbering edits", async () => {
    expect(shouldShowOnboardingOnLoad()).toBe(true);
    completeOnboarding({ preferredMode: "local" });
    expect(shouldShowOnboardingOnLoad()).toBe(false);
    expect(readOnboardingRecord().status).toBe("completed");

    const storage = new IndexedDbVaultStorage(indexedDB, dbName);
    await storage.clear();
    await storage.write(userId, "ideas/smoke.md", "# Smoke\n\nLinks [[other]]");
    await storage.write(userId, "ideas/other.md", "Other body");

    const listed = await storage.list(userId, "ideas", true);
    expect(listed).toContain("ideas/smoke.md");

    const source = createStorageVaultMarkdownSource(userId, storage);
    const { zipBytes } = await buildObsidianVaultZip(source);
    expect(zipBytes.byteLength).toBeGreaterThan(0);

    const hostedMirror = new IndexedDbVaultStorage(indexedDB, `${dbName}-hosted`);
    await hostedMirror.clear();
    await hostedMirror.write(userId, "hosted-only.md", "from server");
    const localCopy = new IndexedDbVaultStorage(indexedDB, `${dbName}-local-copy`);
    await localCopy.clear();
    await importHostedVaultIntoLocal(
      userId,
      localCopy,
      createStorageVaultMarkdownSource(userId, hostedMirror),
    );
    expect(await hostedMirror.read(userId, "hosted-only.md")).toBe("from server");
    expect(await localCopy.read(userId, "hosted-only.md")).toBe("from server");

    const reimportTarget = new IndexedDbVaultStorage(indexedDB, `${dbName}-reimport`);
    await reimportTarget.clear();
    await reimportTarget.write(userId, "ideas/smoke.md", "pre-import local");
    const zipBytes2 = zipSync({
      "ideas/smoke.md": strToU8("# Smoke\n\nfrom zip"),
      "ideas/new-from-zip.md": strToU8("fresh"),
    });
    const importResult = await importMarkdownZipIntoVault(userId, reimportTarget, zipBytes2);

    expect(importResult.imported).toBe(1);
    expect(importResult.conflicted).toBe(1);
    expect(await reimportTarget.read(userId, "ideas/smoke.md")).toBe("pre-import local");
  });
});