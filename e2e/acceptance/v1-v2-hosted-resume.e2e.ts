/**
 * P1-3 — Browser acceptance: interrupted hosted V1→V2 migration must resume
 * through ordinary unlock + V1V2MigrationLifecycleHost against live Postgres.
 *
 * Runs in `bun run test:e2e:hardening` phase 2: gated acceptance bake
 * (`ACCEPTANCE_E2E` + `NEXT_PUBLIC_ACCEPTANCE_E2E`) so hosted vault APIs see an
 * authenticated acceptance identity. Guest `local-guest:…` headers no longer
 * authorize hosted storage. `NEXT_PUBLIC_E2E_HARDENING_V1V2=1` enables interrupt/seed hooks only.
 */
import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACCEPTANCE_USER_HEADER } from "@/lib/acceptance/acceptance-mode";
import { VAULT_PERSISTENCE_MODE_KEY } from "@/lib/vault/client/mode";
import {
  assertAllHostedEnvelopesAreV2Bound,
  countHostedV1Envelopes,
} from "../harness/postgres-vault-inspect";

const ARTIFACTS = join(process.cwd(), "artifacts");
const STEP_LOG = join(ARTIFACTS, "v1-v2-hosted-resume-hardening.log.md");
const PASSPHRASE = "hardening-v1v2-hosted-resume-passphrase";

const NOTE_SEEDS = [
  {
    path: "migration/v1-a.md",
    historyPlaintext: "HIST_A_v1_plain_xyz",
    headPlaintext: "HEAD_A_v1_plain_xyz",
  },
  {
    path: "migration/v1-b.md",
    historyPlaintext: "HIST_B_v1_plain_xyz",
    headPlaintext: "HEAD_B_v1_plain_xyz",
  },
  {
    path: "migration/v1-c.md",
    historyPlaintext: "HIST_C_v1_plain_xyz",
    headPlaintext: "HEAD_C_v1_plain_xyz",
  },
] as const;

async function dismissOnboarding(page: Page) {
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible().catch(() => false)) {
    const skip = page.getByRole("button", { name: /Skip for now/i });
    if (await skip.isVisible().catch(() => false)) {
      await skip.click();
      return;
    }
    const continueBtn = page
      .getByRole("button", { name: /Continue|Start writing/i })
      .first();
    if (await continueBtn.isVisible().catch(() => false)) {
      await continueBtn.click();
    }
  }
}

async function startLocalGuest(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const cta = page.getByTestId("start-locally-cta");
  await expect(cta).toBeVisible({ timeout: 30_000 });
  await cta.click();
  await dismissOnboarding(page);
  await expect(page.getByText("Local-first").first()).toBeVisible({
    timeout: 15_000,
  });
}

async function enableVaultEncryption(page: Page, passphrase: string) {
  await page.goto("/settings");
  await dismissOnboarding(page);
  await expect(page.getByText(/Vault encryption|at rest/i).first()).toBeVisible({
    timeout: 20_000,
  });
  const ack = page
    .locator("label")
    .filter({ hasText: /no reset|permanently unreadable/i })
    .locator('input[type="checkbox"]');
  await ack.scrollIntoViewIfNeeded();
  await ack.check();
  await page.getByPlaceholder("New vault passphrase").fill(passphrase);
  await page.getByPlaceholder("Confirm passphrase").fill(passphrase);
  await page.getByTestId("enable-vault-encryption").click();
  await expect(page.getByText(/Enabled — unlocked/i)).toBeVisible({
    timeout: 180_000,
  });
  // Hosted policy sync must succeed so migration includes the hosted plane.
  await expect(page.getByText(/Hosted ciphertext required/i)).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(/Hosted policy not synced/i)).toHaveCount(0);
}

async function unlockVault(page: Page, passphrase: string) {
  const panel = page.getByTestId("vault-unlock-panel");
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await page.getByPlaceholder("Vault passphrase").fill(passphrase);
  await page.getByRole("button", { name: /^Unlock$/ }).click();
  await expect(panel).toBeHidden({ timeout: 180_000 });
}

async function waitForE2EHooks(page: Page) {
  await expect
    .poll(
      async () =>
        page.evaluate(() => Boolean(window.__agentmemE2E?.seedHostedV1NoteWithHistory)),
      { timeout: 30_000, intervals: [200, 500, 1000] },
    )
    .toBe(true);
}

async function switchToHostedModeAndReload(page: Page) {
  await page.evaluate((modeKey) => {
    localStorage.setItem(modeKey, "hosted");
  }, VAULT_PERSISTENCE_MODE_KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await dismissOnboarding(page);
  const mode = await page.evaluate((modeKey) => localStorage.getItem(modeKey), VAULT_PERSISTENCE_MODE_KEY);
  expect(mode).toBe("hosted");
}

/** Gated acceptance identity headers (never local-guest — hosted rejects those). */
function acceptanceAuthHeaders(userId: string): Record<string, string> {
  return { [ACCEPTANCE_USER_HEADER]: userId };
}

test.describe.configure({ mode: "serial" });

test("hosted V1→V2 interrupt → new context unlock resumes via lifecycle host", async ({
  browser,
}) => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const logLines: string[] = [
    "# Hosted V1→V2 browser resume (hardening)",
    "",
    `Started: ${new Date().toISOString()}`,
    "",
  ];

  let context: BrowserContext | null = null;
  let page: Page;

  try {
    context = await browser.newContext({ serviceWorkers: "allow" });
    page = await context.newPage();
    page.setDefaultTimeout(90_000);

    await startLocalGuest(page);
    const userId = await page.evaluate(() =>
      localStorage.getItem("agentmem:last-vault-user-id"),
    );
    expect(userId).toMatch(/^acceptance:/);
    logLines.push(`- userId: \`${userId}\``);

    // Ensure subsequent navigations / fetches carry gated acceptance identity.
    await context.setExtraHTTPHeaders(acceptanceAuthHeaders(userId!));

    await enableVaultEncryption(page, PASSPHRASE);
    logLines.push("- encryption enabled + hosted policy synced");

    await switchToHostedModeAndReload(page);
    await unlockVault(page, PASSPHRASE);
    await waitForE2EHooks(page);
    // Wait for the post-unlock lifecycle kick to finish BEFORE seeding leftover V1,
    // otherwise the in-flight scan/upgrade can race the seed writes.
    await expect
      .poll(
        async () =>
          page.evaluate(() => window.__agentmemE2E!.readV1V2MigrationRuntimeSnapshot().phase),
        { timeout: 120_000, intervals: [200, 500, 1000] },
      )
      .toMatch(/^(complete|idle|skipped)$/);
    logLines.push("- switched to hosted mode and unlocked (lifecycle settled)");

    // Seed leftover V1 heads + historical revisions through production V1 encrypt + PUT.
    const seeded = await page.evaluate(async (seeds) => {
      const hooks = window.__agentmemE2E;
      if (!hooks) throw new Error("e2e_hooks_missing");
      const results = [];
      for (const seed of seeds) {
        results.push(await hooks.seedHostedV1NoteWithHistory(seed));
      }
      return results;
    }, NOTE_SEEDS);
    expect(seeded.length).toBe(NOTE_SEEDS.length);

    const before = await countHostedV1Envelopes(userId!);
    expect(before.total).toBeGreaterThanOrEqual(NOTE_SEEDS.length * 2);
    expect(before.heads).toBe(NOTE_SEEDS.length);
    expect(before.revisions).toBeGreaterThanOrEqual(NOTE_SEEDS.length * 2);
    logLines.push(
      `- seeded V1 envelopes: heads=${before.heads} revisions_v1=${before.revisions} total=${before.total}`,
    );

    // Interrupt after first successful hosted CAS upgrade. Stay on the unlocked
    // settings page (full goto would clear the in-memory vault key).
    await page.evaluate(() => {
      window.__agentmemE2E!.setV1V2MigrationInterruptAfter(1);
    });
    await expect(page.getByTestId("v1-v2-migration-status")).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: /Resume V1 → V2 upgrade/i }).click();

    await expect
      .poll(
        async () => {
          const snap = await page.evaluate(() =>
            window.__agentmemE2E!.readV1V2MigrationRuntimeSnapshot(),
          );
          if (snap.phase === "complete" && snap.progress?.complete) {
            return "complete_too_soon";
          }
          if (snap.phase === "partial" || snap.phase === "error") {
            return "interrupted";
          }
          return `${snap.phase}:${snap.progress?.remainingV1 ?? "?"}`;
        },
        { timeout: 120_000, intervals: [500, 1000, 2000] },
      )
      .toBe("interrupted");

    const mid = await countHostedV1Envelopes(userId!);
    expect(mid.total).toBeGreaterThan(0);
    expect(mid.total).toBeLessThan(before.total);
    logLines.push(
      `- interrupted mid-migration: remaining_v1=${mid.total} (was ${before.total})`,
    );

    // Close the browser context entirely; resume must not depend on in-memory state.
    const storageState = await context.storageState();
    await context.close();
    context = null;

    context = await browser.newContext({
      serviceWorkers: "allow",
      storageState,
      extraHTTPHeaders: acceptanceAuthHeaders(userId!),
    });
    page = await context.newPage();
    page.setDefaultTimeout(90_000);

    await page.goto("/settings");
    await dismissOnboarding(page);
    // Ordinary UI unlock only — no Resume click, no migration helper calls.
    await unlockVault(page, PASSPHRASE);
    await waitForE2EHooks(page);

    await expect
      .poll(
        async () => {
          const text = await page.getByTestId("v1-v2-migration-status").innerText();
          if (/status:\s*complete/i.test(text) && /remaining 0/i.test(text)) {
            return "complete";
          }
          return text;
        },
        { timeout: 300_000, intervals: [1000, 2000, 5000] },
      )
      .toBe("complete");
    logLines.push("- Settings shows status: complete after fresh-context unlock");

    const bound = await assertAllHostedEnvelopesAreV2Bound(userId!);
    const after = await countHostedV1Envelopes(userId!);
    expect(after.total).toBe(0);
    expect(bound.notes).toBe(NOTE_SEEDS.length);
    expect(bound.revisions).toBeGreaterThanOrEqual(NOTE_SEEDS.length * 2);
    logLines.push(
      `- Postgres: all ${bound.notes} heads + ${bound.revisions} revisions are V2-bound`,
    );

    // API/CAS first while the vault session is still unlocked (full goto clears it).
    const readback = await page.evaluate(async (paths) => {
      return window.__agentmemE2E!.readHostedNotePlaintexts(paths);
    }, NOTE_SEEDS.map((s) => s.path));

    expect(readback.length).toBe(NOTE_SEEDS.length);
    for (const seed of NOTE_SEEDS) {
      const row = readback.find((r) => r.path === seed.path);
      expect(row, seed.path).toBeTruthy();
      expect(row!.head).toBe(seed.headPlaintext);
      expect(row!.revisions.length).toBeGreaterThanOrEqual(2);
      for (const revision of row!.revisions) {
        expect(revision.cipherVersion).toBe(2);
        expect(
          revision.plaintext === seed.headPlaintext ||
            revision.plaintext === seed.historyPlaintext,
        ).toBe(true);
      }
    }
    logLines.push("- API: every head + revision decrypts as V2 after resume");

    // UI: soft-nav via sidebar so the in-memory vault key stays unlocked.
    for (const seed of NOTE_SEEDS) {
      const link = page.locator(`a[href="/vault/${seed.path}"]`).first();
      await expect(link).toBeVisible({ timeout: 15_000 });
      await link.click();
      await page.waitForURL(new RegExp(`/vault/${seed.path.replace(".", "\\.")}$`), {
        timeout: 15_000,
      });
      await expect(page.getByText(seed.headPlaintext, { exact: false })).toBeVisible({
        timeout: 60_000,
      });
    }
    logLines.push("- UI: every note head plaintext readable after resume");

    logLines.push("", `Finished: ${new Date().toISOString()}`, "", "PASS");
    writeFileSync(STEP_LOG, `${logLines.join("\n")}\n`, "utf8");
  } catch (error) {
    logLines.push("", `FAILED: ${error instanceof Error ? error.message : String(error)}`);
    writeFileSync(STEP_LOG, `${logLines.join("\n")}\n`, "utf8");
    throw error;
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
  }
});
