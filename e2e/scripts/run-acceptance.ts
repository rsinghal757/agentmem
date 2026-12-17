/**
 * Full Wave 3 acceptance runner:
 * 1) start two Bun mock Nostr relays
 * 2) migrate + start Next production server with ACCEPTANCE_E2E
 * 3) run Playwright 15-step suite
 * 4) tear down process groups (next-server + relays) on success, failure, and signals
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const ARTIFACTS = join(ROOT, "artifacts");
const RELAYS_FILE = join(ARTIFACTS, "acceptance-relays.json");
const PORT = process.env.E2E_PORT ?? "3100";
const DEBUG_PORT = process.env.RELAY_DEBUG_PORT ?? "3199";
const BASE_URL = `http://127.0.0.1:${PORT}`;

mkdirSync(ARTIFACTS, { recursive: true });

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function run(
  command: string,
  args: string[],
  env: Record<string, string | undefined> = {},
): Promise<{ code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code: code ?? 1 }));
  });
}

async function waitForUrl(url: string, timeoutMs: number) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      // retry
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const children: ChildProcess[] = [];
let shuttingDown = false;

function track(command: string, args: string[], env: Record<string, string | undefined> = {}) {
  // detached + new process group so we can kill the whole tree (next-server children).
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: "inherit",
    detached: true,
  });
  children.push(child);
  return child;
}

function killProcessTree(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

/** Kill listeners on a TCP port by numeric PID only (never pkill -f). */
function killListenersOnPort(port: string) {
  try {
    const out = execFileSync(
      "bash",
      ["-lc", `lsof -tiTCP:${port} -sTCP:LISTEN 2>/dev/null || true`],
      { encoding: "utf8" },
    );
    for (const line of out.split("\n")) {
      const pid = Number(line.trim());
      if (Number.isFinite(pid) && pid > 1) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
}

async function shutdown() {
  if (shuttingDown) {
    // still allow a second SIGKILL sweep of tracked pids
  } else {
    shuttingDown = true;
  }

  for (const child of children) {
    if (child.pid) {
      killProcessTree(child.pid, "SIGTERM");
    }
  }

  await sleep(800);

  for (const child of children) {
    if (child.pid) {
      killProcessTree(child.pid, "SIGKILL");
    }
  }
  children.length = 0;

  killListenersOnPort(PORT);
  killListenersOnPort(DEBUG_PORT);
  await sleep(200);
  // Final SIGKILL for anything still holding the ports.
  try {
    const out = execFileSync(
      "bash",
      [
        "-lc",
        `lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null; lsof -tiTCP:${DEBUG_PORT} -sTCP:LISTEN 2>/dev/null`,
      ],
      { encoding: "utf8" },
    );
    for (const line of out.split("\n")) {
      const pid = Number(line.trim());
      if (Number.isFinite(pid) && pid > 1) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  await sleep(200);
}

function listOrphans(): string {
  try {
    return execFileSync(
      "bash",
      [
        "-lc",
        [
          `echo '--- listen ${PORT} ---'; lsof -iTCP:${PORT} -sTCP:LISTEN -n -P 2>/dev/null || true`,
          `echo '--- listen ${DEBUG_PORT} ---'; lsof -iTCP:${DEBUG_PORT} -sTCP:LISTEN -n -P 2>/dev/null || true`,
        ].join("; "),
      ],
      { encoding: "utf8" },
    ).trim();
  } catch {
    return "";
  }
}

async function assertNoOrphans() {
  let leftover = listOrphans();
  if (
    leftover.includes(`:${PORT}`) ||
    leftover.includes(`:${DEBUG_PORT}`)
  ) {
    await shutdown();
    leftover = listOrphans();
  }
  if (leftover.includes(`:${PORT}`) || leftover.includes(`:${DEBUG_PORT}`)) {
    throw new Error(
      `Orphan listeners remain after acceptance teardown:\n${leftover}`,
    );
  }
  console.log("[acceptance] teardown clean — no listeners on", PORT, "or", DEBUG_PORT);
}

process.on("SIGINT", () => {
  void shutdown().then(() => process.exit(130));
});
process.on("SIGTERM", () => {
  void shutdown().then(() => process.exit(143));
});
process.on("exit", () => {
  for (const child of children) {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // ignore
      }
    }
  }
});

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://agentmem:agentmem@127.0.0.1:5432/agentmem_e2e";

const acceptanceEnv: Record<string, string | undefined> = {
  DATABASE_URL: databaseUrl,
  NEXT_PUBLIC_ENABLE_LOCAL_VAULT: "true",
  ACCEPTANCE_E2E: "1",
  NEXT_PUBLIC_ACCEPTANCE_E2E: "true",
  AUTO_DB_MIGRATE: "true",
  // Ensure production guards do not trip on accidental Clerk / Railway env.
  CLERK_SECRET_KEY: "",
  RAILWAY_ENVIRONMENT: "",
  RAILWAY_ENVIRONMENT_NAME: "",
  RAILWAY_ENVIRONMENT_ID: "",
  RAILWAY_PROJECT_ID: "",
  RAILWAY_DEPLOYMENT_ID: "",
  RAILWAY_PUBLIC_DOMAIN: "",
  VERCEL_ENV: "",
};

async function main() {
  console.log("[acceptance] starting relays…");
  track("bun", ["run", "e2e/harness/start-relays.ts", "--write", RELAYS_FILE, "--hold"]);
  await waitForUrl(`http://127.0.0.1:${DEBUG_PORT}/health`, 30_000);
  if (!existsSync(RELAYS_FILE)) {
    throw new Error("Relays file was not created");
  }
  const relays = JSON.parse(readFileSync(RELAYS_FILE, "utf8")) as { urls: string[] };
  console.log("[acceptance] relays:", relays.urls.join(", "));

  console.log("[acceptance] ensuring DB migrations…");
  const migrate = await run("bun", ["run", "db:migrate"], acceptanceEnv);
  if (migrate.code !== 0) {
    throw new Error("db:migrate failed");
  }

  // Rebuild so NEXT_PUBLIC_* flags are baked in
  console.log("[acceptance] building Next.js with acceptance flags…");
  const build = await run("bun", ["run", "build"], acceptanceEnv);
  if (build.code !== 0) {
    throw new Error("build failed");
  }

  console.log("[acceptance] starting Next.js on", BASE_URL);
  track("bun", ["run", "start", "--", "-p", PORT], acceptanceEnv);
  await waitForUrl(BASE_URL, 60_000);

  writeFileSync(
    join(ARTIFACTS, "acceptance-env.json"),
    JSON.stringify(
      {
        baseUrl: BASE_URL,
        relays: relays.urls,
        acceptanceE2E: true,
        localVault: true,
      },
      null,
      2,
    ),
  );

  console.log("[acceptance] running Playwright acceptance suites…");
  const pw = await run(
    "bunx",
    [
      "playwright",
      "test",
      "-c",
      "e2e/playwright.config.ts",
      "e2e/acceptance/mvp-15-step.e2e.ts",
      "e2e/acceptance/relay-no-nip11-limit.e2e.ts",
    ],
    {
      ...acceptanceEnv,
      E2E_BASE_URL: BASE_URL,
      E2E_RELAYS_FILE: RELAYS_FILE,
    },
  );

  await shutdown();
  await assertNoOrphans();
  if (pw.code !== 0) {
    process.exit(pw.code);
  }
  console.log("[acceptance] PASS — see artifacts/mvp-15-step-acceptance.log.md");
}

main().catch(async (error) => {
  console.error(error);
  await shutdown();
  try {
    await assertNoOrphans();
  } catch (orphanError) {
    console.error(orphanError);
  }
  process.exit(1);
});
