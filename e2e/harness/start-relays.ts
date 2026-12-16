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
// completeness (silent-cap ambiguity suites set nip11MaxLimit: null explicitly).
const relayA = new MockNostrRelay({ nip11MaxLimit: 500 });
const relayB = new MockNostrRelay({ nip11MaxLimit: 500 });
const urlA = relayA.start();
const urlB = relayB.start();

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(
  outPath,
  JSON.stringify(
    {
      urls: [urlA, urlB],
      debugUrl: `http://127.0.0.1:${debugPort}`,
      startedAt: new Date().toISOString(),
      pid: process.pid,
    },
    null,
    2,
  ),
);

console.log(JSON.stringify({ urls: [urlA, urlB], outPath, debugPort }));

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
      });
    }
    if (path === "/health") {
      return Response.json({ ok: true, urls: [urlA, urlB] });
    }
    return new Response("relay debug", { status: 200 });
  },
});

if (hold) {
  const shutdown = () => {
    relayA.stop();
    relayB.stop();
    debugServer.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await new Promise(() => {});
}
