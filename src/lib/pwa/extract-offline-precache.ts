import { readFileSync } from "node:fs";

export type BuildManifestJson = {
  rootMainFiles?: string[];
  polyfillFiles?: string[];
};

export type OfflineClientReferenceManifest = {
  clientModules?: Record<string, { chunks?: string[] }>;
  entryJSFiles?: Record<string, string[]>;
  entryCSSFiles?: Record<string, Array<{ path: string }>>;
};

const LAYOUT_ENTRY = "[project]/src/app/layout";
const OFFLINE_PAGE_ENTRY = "[project]/src/app/offline/page";

export function staticAssetUrl(relativePath: string): string {
  if (relativePath.startsWith("/_next/static/")) {
    return relativePath;
  }
  if (relativePath.startsWith("static/")) {
    return `/_next/${relativePath}`;
  }
  return `/_next/static/${relativePath}`;
}

export function collectStaticUrlsFromHtml(html: string): string[] {
  const urls = new Set<string>();
  const pattern = /(?:href|src)="(\/_next\/static\/[^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    urls.add(match[1]);
  }
  return [...urls];
}

export function parseOfflineClientReferenceManifest(fileContent: string): OfflineClientReferenceManifest {
  const marker = 'globalThis.__RSC_MANIFEST["/offline/page"] = ';
  const start = fileContent.indexOf(marker);
  if (start === -1) {
    throw new Error("Offline client reference manifest not found.");
  }
  const jsonText = fileContent.slice(start + marker.length).replace(/;\s*$/, "");
  return JSON.parse(jsonText) as OfflineClientReferenceManifest;
}

function addChunks(target: Set<string>, chunks: string[] | undefined): void {
  for (const chunk of chunks ?? []) {
    target.add(staticAssetUrl(chunk));
  }
}

export function extractOfflinePrecacheUrls(input: {
  buildManifest: BuildManifestJson;
  offlineClientManifest: OfflineClientReferenceManifest;
  offlineHtml: string;
}): string[] {
  const urls = new Set<string>();

  addChunks(urls, input.buildManifest.rootMainFiles);
  addChunks(urls, input.buildManifest.polyfillFiles);

  addChunks(urls, input.offlineClientManifest.entryJSFiles?.[LAYOUT_ENTRY]);
  addChunks(urls, input.offlineClientManifest.entryJSFiles?.[OFFLINE_PAGE_ENTRY]);

  for (const entries of Object.values(input.offlineClientManifest.entryCSSFiles ?? {})) {
    for (const entry of entries) {
      urls.add(staticAssetUrl(entry.path));
    }
  }

  for (const moduleInfo of Object.values(input.offlineClientManifest.clientModules ?? {})) {
    addChunks(urls, moduleInfo.chunks);
  }

  for (const url of collectStaticUrlsFromHtml(input.offlineHtml)) {
    urls.add(url);
  }

  return [...urls].sort();
}

export function extractOfflinePrecacheFromNextOutput(rootDir: string): string[] {
  const buildManifest = JSON.parse(
    readFileSync(`${rootDir}/.next/build-manifest.json`, "utf8"),
  ) as BuildManifestJson;
  const offlineClientManifest = parseOfflineClientReferenceManifest(
    readFileSync(`${rootDir}/.next/server/app/offline/page_client-reference-manifest.js`, "utf8"),
  );
  const offlineHtml = readFileSync(`${rootDir}/.next/server/app/offline.html`, "utf8");
  return extractOfflinePrecacheUrls({ buildManifest, offlineClientManifest, offlineHtml });
}