/** Resolved at `build:sw` time and embedded in the service worker + client env. */
export function resolveSwBuildId(): string {
  return (
    process.env.SW_BUILD_ID ??
    process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ??
    process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ??
    process.env.GITHUB_SHA?.slice(0, 12) ??
    "local-dev"
  );
}

export function swCacheName(buildId: string): string {
  return `agentmem-shell-${buildId}`;
}

export const AGENTMEM_CACHE_PREFIX = "agentmem-shell-";