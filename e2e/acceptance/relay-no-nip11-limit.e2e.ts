import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { AcceptanceStepLog } from "../harness/step-log";

const ARTIFACTS = join(process.cwd(), "artifacts");
const STEP_LOG = join(ARTIFACTS, "relay-no-nip11-limit-acceptance.log.md");
const RELAYS_FILE =
  process.env.E2E_RELAYS_FILE ?? join(ARTIFACTS, "acceptance-relays.json");

type RelaysFile = {
  urls: string[];
  noNip11LimitUrls?: string[];
};

function loadNoNip11RelayUrls(): string[] {
  if (!existsSync(RELAYS_FILE)) {
    throw new Error(
      `Missing relays file at ${RELAYS_FILE}. Run via bun run test:e2e:acceptance`,
    );
  }
  const parsed = JSON.parse(readFileSync(RELAYS_FILE, "utf8")) as RelaysFile;
  const urls = parsed.noNip11LimitUrls ?? [];
  if (urls.length < 1) {
    throw new Error(
      "Need at least one noNip11LimitUrls entry (nip11MaxLimit: null relays)",
    );
  }
  return urls;
}

async function dismissOnboarding(page: Page) {
  const dialog = page.getByRole("dialog");
  if (await dialog.isVisible().catch(() => false)) {
    const skip = page.getByRole("button", { name: /Skip for now/i });
    if (await skip.isVisible().catch(() => false)) {
      await skip.click();
      return;
    }
    const continueBtn = page.getByRole("button", { name: /Continue|Start writing/i }).first();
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
  await expect(page.getByText("Local-first").first()).toBeVisible({ timeout: 15_000 });
}

async function createNoteViaRail(page: Page, path: string, body: string) {
  await page.goto("/");
  const deskInput = page.locator("#desk-new-note");
  if (await deskInput.isVisible().catch(() => false)) {
    await deskInput.fill(path);
    await page.getByRole("button", { name: "Create note" }).first().click();
  } else {
    await page.getByRole("button", { name: "New note" }).click();
    await page.getByLabel("New note path").fill(path);
    await page.getByRole("button", { name: "Create note" }).click();
  }
  await page.waitForURL(/\/vault\//, { timeout: 15_000 });
  const edit = page.getByRole("button", { name: /^Edit$/ });
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await edit.click();
  const editor = page.locator('[contenteditable="true"][data-placeholder="Start writing…"]');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.evaluate((text) => {
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
  }, body);
  await page.getByRole("button", { name: /^Save$/ }).click();
  await expect(page.getByRole("button", { name: /^Edit$/ })).toBeVisible({ timeout: 15_000 });
}

/**
 * Freeze Date.now (timers keep running) while creating/publishing notes so
 * outbox stamps share one unix second. With nip11MaxLimit omitted that
 * same-timestamp pull is unverified_ambiguous; an uncapped relay still returns
 * every event.
 */
async function createNotesWithFrozenPublishSecond(
  page: Page,
  notes: Array<{ path: string; body: string }>,
) {
  await page.clock.setFixedTime(new Date("2030-06-15T12:00:00.000Z"));
  for (const note of notes) {
    await createNoteViaRail(page, note.path, note.body);
  }
  await openSettings(page);
  await syncNowAllowingUnverified(page);
}

async function openSettings(page: Page) {
  await page.goto("/settings");
  await dismissOnboarding(page);
}

/**
 * Sync until the cycle completes and the outbox is quiet.
 * Unlike the 15-step helper, Partial sync (completeness unverified) is a
 * success state here — that is the soft-ambiguity signal under no NIP-11.
 */
async function syncNowAllowingUnverified(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-testid="sync-cycle-status"]').forEach((el) => el.remove());
  });
  const buttons = page.getByRole("button", { name: /^Sync now$/i });
  const count = await buttons.count();
  if (count > 1) {
    await buttons.nth(1).click();
  } else {
    await buttons.first().click();
  }
  await expect(page.getByTestId("sync-cycle-status")).toHaveText(/Sync cycle completed\./i, {
    timeout: 60_000,
  });
  await expect
    .poll(
      async () => {
        const panel = page.getByTestId("relay-sync-status-panel");
        const text = await panel.innerText();
        const outboxMatch = text.match(/Outbox pending\s+(\d+)/i);
        const outbox = outboxMatch ? Number(outboxMatch[1]) : -1;
        const phaseLine = (await panel.locator("p").nth(1).innerText().catch(() => "")).trim();
        if (outbox !== 0) return `outbox=${outbox} phase=${phaseLine}`;
        if (/syncing/i.test(phaseLine)) return `phase=${phaseLine}`;
        if (/error/i.test(phaseLine)) return `fatal=${phaseLine}`;
        if (
          /^Synced$/i.test(phaseLine) ||
          /^Idle$/i.test(phaseLine) ||
          /Partial sync/i.test(phaseLine)
        ) {
          return "quiet";
        }
        return `phase=${phaseLine}`;
      },
      { timeout: 90_000, intervals: [500, 1000, 2000] },
    )
    .toBe("quiet");
}

async function enableRelaySync(page: Page, relayUrls: string[]) {
  await openSettings(page);
  const syncToggle = page
    .locator("label")
    .filter({ hasText: /Enable relay sync/i })
    .locator("input");
  await syncToggle.check();
  for (const url of relayUrls) {
    await page.getByPlaceholder("wss://relay.example.com").fill(url);
    await page.getByRole("button", { name: /^Add$/ }).click();
  }
  await page.getByRole("button", { name: /Save settings/i }).click();
  await expect(page.getByTestId("relay-sync-status-panel")).toBeVisible({
    timeout: 15_000,
  });
}

async function assertUnverifiedCompletenessUi(page: Page) {
  const panel = page.getByTestId("relay-sync-status-panel");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByTestId("relay-completeness-ambiguous")).toBeVisible({
    timeout: 30_000,
  });
  await expect(panel.locator("p").nth(1)).toHaveText(/Partial sync.*completeness unverified/i, {
    timeout: 15_000,
  });
  await expect(panel.locator("p").nth(1)).not.toHaveText(/^Error$/i);
}

test.describe.configure({ mode: "serial" });

test("browser sync on relays with no NIP-11 max_limit stays usable and shows unverified completeness", async ({
  browser,
}) => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const log = new AcceptanceStepLog(STEP_LOG, {
    title: "0xMem — browser sync without NIP-11 max_limit",
    expectedTotal: 5,
  });
  const relayUrls = loadNoNip11RelayUrls();
  const notePath = "sync/no-nip11-from-a.md";
  const noteBody = "Shared via no-NIP-11 relays for Profile B.";
  const notePath2 = "sync/no-nip11-from-a-2.md";
  const noteBody2 = "Second offline-queued note for same-second publish.";

  let contextA: BrowserContext | null = null;
  let contextB: BrowserContext | null = null;
  let pageA: Page;
  let pageB: Page;
  let nsecBackup = "";

  try {
    contextA = await browser.newContext({ serviceWorkers: "block" });
    contextB = await browser.newContext({ serviceWorkers: "block" });
    await contextA.grantPermissions(["clipboard-read", "clipboard-write"]);
    await contextB.grantPermissions(["clipboard-read", "clipboard-write"]);
    pageA = await contextA.newPage();
    pageB = await contextB.newPage();
    pageA.setDefaultTimeout(45_000);
    pageB.setDefaultTimeout(45_000);

    await log.run(1, "Profile A: local guest + Nostr identity", async () => {
      await startLocalGuest(pageA);
      await openSettings(pageA);
      const risk = pageA
        .locator("label")
        .filter({ hasText: /I understand anyone with this browser profile/i })
        .locator("input[type=checkbox]");
      await risk.scrollIntoViewIfNeeded();
      await risk.check();
      await pageA.getByRole("button", { name: /Generate local key/i }).click();
      await expect(pageA.getByRole("button", { name: /Copy nsec backup/i })).toBeVisible({
        timeout: 20_000,
      });
      await pageA.getByRole("button", { name: /Copy nsec backup/i }).click();
      await pageA.waitForTimeout(500);
      nsecBackup = await pageA.evaluate(async () => {
        try {
          return await navigator.clipboard.readText();
        } catch {
          return "";
        }
      });
      if (!nsecBackup.startsWith("nsec1")) {
        const bodyText = await pageA.locator("body").innerText();
        const match = bodyText.match(/nsec1[a-z0-9]+/i);
        if (match) nsecBackup = match[0];
      }
      expect(nsecBackup.startsWith("nsec1")).toBe(true);
    });

    await log.run(2, "Profile A: enable sync on no-NIP-11 relays + publish note", async () => {
      await enableRelaySync(pageA, relayUrls);
      for (const url of relayUrls) {
        await expect(pageA.getByText(url)).toBeVisible();
      }
      // Freeze Date.now during create+sync so revision events share created_at.
      // Unknown NIP-11 max_limit → soft unverified_ambiguous; uncapped relay
      // still returns every event so the peer can converge.
      await createNotesWithFrozenPublishSecond(pageA, [
        { path: notePath, body: noteBody },
        { path: notePath2, body: noteBody2 },
      ]);
      await pageA.goto(`/vault/${notePath}`);
      await expect(pageA.getByText(noteBody)).toBeVisible({ timeout: 15_000 });
    });

    await log.run(3, "Profile A: sync status shows unverified / partial completeness", async () => {
      await openSettings(pageA);
      await assertUnverifiedCompletenessUi(pageA);
      // App stays usable: settings remain interactive, no fatal sync error loop.
      await expect(pageA.getByRole("button", { name: /^Sync now$/i }).first()).toBeEnabled();
      const panelText = await pageA.getByTestId("relay-sync-status-panel").innerText();
      expect(panelText).not.toMatch(/Incomplete relay sync/i);
    });

    await log.run(4, "Profile B: import identity, sync, receive note without fatal error", async () => {
      await startLocalGuest(pageB);
      await openSettings(pageB);
      await pageB
        .locator("label")
        .filter({ hasText: /I understand anyone with this browser profile/i })
        .locator("input[type=checkbox]")
        .check();
      await pageB.getByPlaceholder(/nsec1/i).fill(nsecBackup);
      await pageB.getByRole("button", { name: /Import nsec/i }).click();
      await expect(pageB.getByRole("button", { name: /Copy nsec backup/i })).toBeVisible({
        timeout: 20_000,
      });

      await enableRelaySync(pageB, relayUrls);
      await syncNowAllowingUnverified(pageB);
      await assertUnverifiedCompletenessUi(pageB);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await pageB.goto(`/vault/${notePath}`);
        if (await pageB.getByText(noteBody).isVisible().catch(() => false)) {
          break;
        }
        await openSettings(pageB);
        await syncNowAllowingUnverified(pageB);
        await pageB.waitForTimeout(2000);
      }
      await pageB.goto(`/vault/${notePath}`);
      await expect(pageB.getByText(noteBody)).toBeVisible({ timeout: 15_000 });
      await pageB.goto(`/vault/${notePath2}`);
      await expect(pageB.getByText(noteBody2)).toBeVisible({ timeout: 15_000 });
      await openSettings(pageB);
      await expect(pageB.getByTestId("relay-sync-status-panel").locator("p").nth(1)).not.toHaveText(
        /^Error$/i,
      );
    });

    await log.run(5, "Round-trip: note created on B appears on A", async () => {
      const replyPath = "sync/no-nip11-from-b.md";
      const replyBody = "Reply from Profile B over no-NIP-11 relays.";
      await createNoteViaRail(pageB, replyPath, replyBody);
      await openSettings(pageB);
      await syncNowAllowingUnverified(pageB);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        await openSettings(pageA);
        await syncNowAllowingUnverified(pageA);
        await pageA.goto(`/vault/${replyPath}`);
        if (await pageA.getByText(replyBody).isVisible().catch(() => false)) {
          break;
        }
        await pageA.waitForTimeout(2000);
      }
      await pageA.goto(`/vault/${replyPath}`);
      await expect(pageA.getByText(replyBody)).toBeVisible({ timeout: 15_000 });
      await openSettings(pageA);
      await expect(pageA.getByRole("button", { name: /^Sync now$/i }).first()).toBeEnabled();
    });
  } finally {
    await contextA?.close();
    await contextB?.close();
    log.finish();
  }
});
