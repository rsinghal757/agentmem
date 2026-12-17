/**
 * Bun entrypoint: start two MockNostrRelay instances and write their URLs.
 * Also serves a tiny HTTP debug API on RELAY_DEBUG_PORT (default 3199):
 *   GET /events → { counts, contents }
 * Usage: bun run e2e/harness/start-relays.ts [--write path] [--hold]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { MockNostrRelay } from "../../src/lib/nostr/test/mock-relay";

const writeArgIdx = process.argv.indexOf("--write");
const outPath =
  writeArgIdx >= 0
    ? process.argv[writeArgIdx + 1]
    : "artifacts/acceptance-relays.json";
const hold = process.argv.includes("--hold");
const debugPort = Number(process.env.RELAY_DEBUG_PORT ?? "3199");

// Advertise generous NIP-11 max_limit so multi-device acceptance can verify
// completeness. A separate no-NIP-11 pair omits max_limit so same-second
// multi-revision pulls cannot prove completeness (soft unverified UI) while
// still returning every event on an uncapped relay (sync can converge).
const relayA = new MockNostrRelay({ nip11MaxLimit: 500 });
const relayB = new MockNostrRelay({ nip11MaxLimit: 500 });
const noNip11RelayA = new MockNostrRelay({ nip11MaxLimit: null });
const noNip11RelayB = new MockNostrRelay({ nip11MaxLimit: null });
const urlA = relayA.start();
const urlB = relayB.start();
const noNip11UrlA = noNip11RelayA.start();
const noNip11UrlB = noNip11RelayB.start();

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(
  outPath,
  JSON.stringify(
    {
      urls: [urlA, urlB],
      noNip11LimitUrls: [noNip11UrlA, noNip11UrlB],
      debugUrl: `http://127.0.0.1:${debugPort}`,
      startedAt: new Date().toISOString(),
      pid: process.pid,
    },
    null,
    2,
  ),
);

console.log(
  JSON.stringify({
    urls: [urlA, urlB],
    noNip11LimitUrls: [noNip11UrlA, noNip11UrlB],
    outPath,
    debugPort,
  }),
);

const debugServer = Bun.serve({
  port: debugPort,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/events") {
      return Response.json({
        relayA: {
          count: relayA.events.length,
          contents: relayA.events.map((e) => e.content),
          ids: relayA.events.map((e) => e.id),
        },
        relayB: {
          count: relayB.events.length,
          contents: relayB.events.map((e) => e.content),
          ids: relayB.events.map((e) => e.id),
        },
        noNip11RelayA: {
          count: noNip11RelayA.events.length,
          contents: noNip11RelayA.events.map((e) => e.content),
          ids: noNip11RelayA.events.map((e) => e.id),
        },
        noNip11RelayB: {
          count: noNip11RelayB.events.length,
          contents: noNip11RelayB.events.map((e) => e.content),
          ids: noNip11RelayB.events.map((e) => e.id),
        },
      });
    }
    if (path === "/health") {
      return Response.json({
        ok: true,
        urls: [urlA, urlB],
        noNip11LimitUrls: [noNip11UrlA, noNip11UrlB],
      });
    }
    return new Response("relay debug", { status: 200 });
  },
});

if (hold) {
  const shutdown = () => {
    relayA.stop();
    relayB.stop();
    noNip11RelayA.stop();
    noNip11RelayB.stop();
    debugServer.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}
