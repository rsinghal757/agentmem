import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  extractOfflinePrecacheUrls,
  parseOfflineClientReferenceManifest,
} from "./extract-offline-precache";

const fixtureDir = resolve(import.meta.dir, "fixtures/offline-precache");

describe("extractOfflinePrecacheUrls", () => {
  test("merges build manifest, client reference manifest, and offline HTML", () => {
    const buildManifest = JSON.parse(
      readFileSync(`${fixtureDir}/build-manifest.json`, "utf8"),
    );
    const offlineClientManifest = parseOfflineClientReferenceManifest(
      readFileSync(`${fixtureDir}/offline-client-manifest.js`, "utf8"),
    );
    const offlineHtml = readFileSync(`${fixtureDir}/offline.html`, "utf8");

    const urls = extractOfflinePrecacheUrls({
      buildManifest,
      offlineClientManifest,
      offlineHtml,
    });

    expect(urls).toEqual(
      [
        "/_next/static/chunks/from-html.css",
        "/_next/static/chunks/from-html.js",
        "/_next/static/chunks/layout-a.js",
        "/_next/static/chunks/layout-b.js",
        "/_next/static/chunks/layout.css",
        "/_next/static/chunks/offline-page.js",
        "/_next/static/chunks/offline-shell.js",
        "/_next/static/chunks/polyfill.js",
        "/_next/static/chunks/root-main.js",
      ].sort(),
    );
  });
});