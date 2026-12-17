/**
 * Deterministic proof that step 4's old Edit/type/Save/navigate sequence races
 * the async save, and the new waits pass under the same artificial delay.
 *
 * Artificial delay: capture-phase listener on Save swallows the first click and
 * re-dispatches after SAVE_DELAY_MS (simulates a slow writeFile/refresh). No
 * product code changes; proof-only.
 *
 * Usage (server already on E2E_BASE_URL with acceptance flags + relays file):
 *   bun run e2e/scripts/prove-step4-editor-race.ts
 */
import { chromium, expect, type Page } from "@playwright/test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSampleObsidianZip } from "../harness/fixtures";

const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3100";
const SAVE_DELAY_MS = Number(process.env.PROOF_SAVE_DELAY_MS ?? "2500");
const ARTIFACTS = join(process.cwd(), "artifacts");
const OUT = join(ARTIFACTS, "step4-editor-race-proof.log");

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

async function importZip(page: Page, zipPath: string) {
  await page.goto("/settings/portability");
  await dismissOnboarding(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: /Import ZIP/i }).click(),
  ]);
  await chooser.setFiles(zipPath);
  await expect(
    page.getByRole("status").filter({ hasText: /Import:/i }),
  ).toBeVisible({ timeout: 20_000 });
}

/** Swallow the first Save click; re-click after delay so write starts late. */
async function armSlowSave(page: Page, delayMs: number) {
  await page.evaluate((ms) => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      /^Save$/.test((b.textContent || "").replace(/\s+/g, " ").trim()),
    );
    if (!btn) throw new Error("Save button not found for slow-save arming");
    const handler = (ev: Event) => {
      ev.stopImmediatePropagation();
      ev.preventDefault();
      btn.removeEventListener("click", handler, true);
      window.setTimeout(() => {
        (btn as HTMLButtonElement).click();
      }, ms);
    };
    btn.addEventListener("click", handler, true);
  }, delayMs);
}

async function prepareOfflineDay1(page: Page) {
  await page.goto("/offline?note=journal/day-1.md");
  await expect(page.getByText(/Day 1|Offline editable/i).first()).toBeVisible({
    timeout: 15_000,
  });
}

/** Pre-fix sequence: open editor with Day 1 ready (shared by old/new after arm). */
async function enterEditorReady(page: Page) {
  const edit = page.getByRole("button", { name: /^Edit$/ });
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await expect(edit).toBeEnabled();
  await edit.click();
  const editor = page.locator(
    '[contenteditable="true"][data-placeholder="Start writing…"]',
  );
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await expect(editor).toContainText(/Day 1/);
  await editor.click();
  await page.keyboard.type("\nEdited offline on Profile A.\n");
  await armSlowSave(page, SAVE_DELAY_MS);
  return { edit, editor };
}

async function runOldSequence(page: Page): Promise<{ ok: boolean; detail: string }> {
  await prepareOfflineDay1(page);
  await enterEditorReady(page);
  // OLD: click Save then navigate immediately — does not wait for view mode / text.
  await page.getByRole("button", { name: /^Save$/ }).click();
  await page.goto("/vault/journal/day-1.md");
  try {
    await expect(page.getByText(/Edited offline on Profile A/i)).toBeVisible({
      timeout: 5_000,
    });
    return { ok: true, detail: "OLD unexpectedly saw persisted text" };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runNewSequence(page: Page): Promise<{ ok: boolean; detail: string }> {
  await prepareOfflineDay1(page);
  const { edit } = await enterEditorReady(page);
  await page.getByRole("button", { name: /^Save$/ }).click();
  // NEW: wait for edit mode to close and persisted text before navigating.
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Edited offline on Profile A/i)).toBeVisible({
    timeout: 15_000,
  });
  await page.goto("/vault/journal/day-1.md");
  try {
    await expect(page.getByText(/Edited offline on Profile A/i)).toBeVisible({
      timeout: 10_000,
    });
    return { ok: true, detail: "NEW saw persisted text after waits" };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  mkdirSync(ARTIFACTS, { recursive: true });
  const lines: string[] = [];
  const log = (line: string) => {
    lines.push(line);
    console.log(line);
  };

  log(`# step-4 editor race proof`);
  log(`baseURL=${BASE_URL}`);
  log(`SAVE_DELAY_MS=${SAVE_DELAY_MS}`);
  log(`started=${new Date().toISOString()}`);

  const fixtureDir = mkdtempSync(join(tmpdir(), "agentmem-proof-"));
  const zipPath = writeSampleObsidianZip(fixtureDir);

  const browser = await chromium.launch();
  const context = await browser.newContext({
    serviceWorkers: "block",
    baseURL: BASE_URL,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);

  try {
    await startLocalGuest(page);
    await importZip(page, zipPath);

    log("");
    log("## OLD sequence (Save → immediate navigate)");
    const oldResult = await runOldSequence(page);
    log(`old.ok=${oldResult.ok}`);
    log(`old.detail=${oldResult.detail}`);

    // Fresh guest context so IndexedDB from OLD does not leak into NEW.
    await context.close();
    const context2 = await browser.newContext({
      serviceWorkers: "block",
      baseURL: BASE_URL,
    });
    await context2.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page2 = await context2.newPage();
    page2.setDefaultTimeout(45_000);
    await startLocalGuest(page2);
    await importZip(page2, zipPath);

    log("");
    log("## NEW sequence (Save → wait Edit + text → navigate)");
    const newResult = await runNewSequence(page2);
    log(`new.ok=${newResult.ok}`);
    log(`new.detail=${newResult.detail}`);

    const proved = oldResult.ok === false && newResult.ok === true;
    log("");
    log(`## verdict`);
    log(`proved=${proved}`);
    log(
      proved
        ? "PASS: OLD failed under slow save; NEW passed with editor-state waits."
        : "FAIL: expected OLD fail + NEW pass under the same SAVE_DELAY_MS.",
    );

    writeFileSync(OUT, lines.join("\n") + "\n", "utf8");
    await context2.close();
    await browser.close();
    if (!proved) process.exit(1);
  } catch (err) {
    log(`fatal=${err instanceof Error ? err.message : String(err)}`);
    writeFileSync(OUT, lines.join("\n") + "\n", "utf8");
    await browser.close();
    process.exit(1);
  }
}

main();
