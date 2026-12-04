import { PRECACHE_URLS } from "./cache-policy";
import { SW_EXTRA_PRECACHE_URLS } from "./generated-sw-precache";

export function allShellPrecacheUrls(): readonly string[] {
  return [...PRECACHE_URLS, ...SW_EXTRA_PRECACHE_URLS];
}