/**
 * Hardening Item 8 runner (two phases):
 * 1) Ordinary production bake (NO ACCEPTANCE_E2E, NO Clerk) → production-hardening suite
 * 2) Gated acceptance bake → hosted V1→V2 interrupted-resume (#112) — hosted storage
 *    requires authenticated identity; guest headers no longer authorize vault APIs
 * 3) Tear down process groups (next-server) on success, failure, and signals
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const ARTIFACTS = join(ROOT, "artifacts");
const PORT = process.env.E2E_HARDENING_PORT ?? "3110";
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
      // ignore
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
  if (!shuttingDown) {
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
  await sleep(200);
  try {
    const out = execFileSync(
      "bash",
      ["-lc", `lsof -tiTCP:${PORT} -sTCP:LISTEN 2>/dev/null || true`],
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
  shuttingDown = false;
}

function listOrphans(): string {
  try {
    return execFileSync(
      "bash",
      [
        "-lc",
        [
          `echo '--- listen ${PORT} ---'; lsof -iTCP:${PORT} -sTCP:LISTEN -n -P 2>/dev/null || true`,
          `echo '--- next-server ---'; pgrep -a next-server 2>/dev/null || true`,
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
  if (leftover.includes(`:${PORT}`)) {
    await shutdown();
    leftover = listOrphans();
  }
  if (leftover.includes(`:${PORT}`)) {
    throw new Error(
      `Orphan listeners remain after hardening teardown:\n${leftover}`,
    );
  }
  console.log("[hardening] teardown clean — no listeners on", PORT);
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

const sharedClears: Record<string, string | undefined> = {
  DATABASE_URL: databaseUrl,
  NEXT_PUBLIC_ENABLE_LOCAL_VAULT: "true",
  AUTO_DB_MIGRATE: "true",
  CLERK_SECRET_KEY: "",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
  RAILWAY_ENVIRONMENT: "",
  RAILWAY_ENVIRONMENT_NAME: "",
  RAILWAY_ENVIRONMENT_ID: "",
  RAILWAY_PROJECT_ID: "",
  RAILWAY_DEPLOYMENT_ID: "",
  RAILWAY_PUBLIC_DOMAIN: "",
  VERCEL_ENV: "",
  // CI/test-only opt-in for next.config NEXT_PUBLIC_E2E_* build guard.
  AGENTMEM_ALLOW_E2E_HOOKS: "1",
};

/** Ordinary production env: local vault on, acceptance off, Clerk absent. */
const prodEnv: Record<string, string | undefined> = {
  ...sharedClears,
  ACCEPTANCE_E2E: "",
  NEXT_PUBLIC_ACCEPTANCE_E2E: "",
  // Present in the Item 8 bake so a single client flag set is fine; hooks are
  // only exercised by the acceptance-phase V1→V2 suite.
  NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
};

/**
 * Gated acceptance env for #112 hosted V1→V2 resume.
 * Hosted vault APIs require Clerk or this gated acceptance identity — never
 * local-guest headers. Still hard-disabled in deploy contexts via acceptance-mode.ts.
 */
const acceptanceHostedEnv: Record<string, string | undefined> = {
  ...sharedClears,
  ACCEPTANCE_E2E: "1",
  NEXT_PUBLIC_ACCEPTANCE_E2E: "true",
  NEXT_PUBLIC_E2E_HARDENING_V1V2: "1",
};

async function bakeAndRun(options: {
  label: string;
  env: Record<string, string | undefined>;
  testFile: string;
  envArtifact: Record<string, unknown>;
}): Promise<number> {
  console.log(`[hardening] building Next.js (${options.label})…`);
  const build = await run("bun", ["run", "build"], options.env);
  if (build.code !== 0) {
    throw new Error(`build failed (${options.label})`);
  }

  console.log("[hardening] starting Next.js on", BASE_URL, `(${options.label})`);
  track("bun", ["run", "start", "--", "-p", PORT], options.env);
  await waitForUrl(BASE_URL, 60_000);

  writeFileSync(
    join(ARTIFACTS, "hardening-env.json"),
    JSON.stringify({ baseUrl: BASE_URL, ...options.envArtifact }, null, 2),
  );

  console.log(`[hardening] running Playwright ${options.testFile}…`);
  const pw = await run(
    "bunx",
    [
      "playwright",
      "test",
      "-c",
      "e2e/playwright.hardening.config.ts",
      options.testFile,
    ],
    {
      ...options.env,
      E2E_BASE_URL: BASE_URL,
    },
  );

  await shutdown();
  await assertNoOrphans();
  return pw.code;
}

async function main() {
  console.log("[hardening] ensuring DB migrations…");
  const migrate = await run("bun", ["run", "db:migrate"], prodEnv);
  if (migrate.code !== 0) {
    throw new Error("db:migrate failed");
  }

  const item8 = await bakeAndRun({
    label: "ordinary production — no ACCEPTANCE_E2E, no Clerk",
    env: prodEnv,
    testFile: "e2e/acceptance/production-hardening.e2e.ts",
    envArtifact: {
      phase: "item8-ordinary-production",
      acceptanceE2E: false,
      clerkKeys: false,
      localVault: true,
      serviceWorkers: "allow",
    },
  });
  if (item8 !== 0) {
    process.exit(item8);
  }

  const hostedResume = await bakeAndRun({
    label: "gated acceptance — hosted V1→V2 resume (#112)",
    env: acceptanceHostedEnv,
    testFile: "e2e/acceptance/v1-v2-hosted-resume.e2e.ts",
    envArtifact: {
      phase: "v1v2-hosted-resume-acceptance",
      acceptanceE2E: true,
      clerkKeys: false,
      localVault: true,
      serviceWorkers: "allow",
      hostedAuth: "acceptance-identity",
    },
  });
  if (hostedResume !== 0) {
    process.exit(hostedResume);
  }

  console.log(
    "[hardening] PASS — see artifacts/production-hardening-acceptance.log.md and artifacts/v1-v2-hosted-resume-hardening.log.md",
  );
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
