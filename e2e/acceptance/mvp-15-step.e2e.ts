import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeSampleObsidianZip } from "../harness/fixtures";
import { AcceptanceStepLog } from "../harness/step-log";

const ARTIFACTS = join(process.cwd(), "artifacts");
const STEP_LOG = join(ARTIFACTS, "mvp-15-step-acceptance.log.md");
const RELAYS_FILE =
  process.env.E2E_RELAYS_FILE ?? join(ARTIFACTS, "acceptance-relays.json");

function loadRelayUrls(): string[] {
  if (!existsSync(RELAYS_FILE)) {
    throw new Error(
      `Missing relays file at ${RELAYS_FILE}. Run via bun run test:e2e:acceptance`,
    );
  }
  const parsed = JSON.parse(readFileSync(RELAYS_FILE, "utf8")) as { urls: string[] };
  if (!parsed.urls || parsed.urls.length < 2) {
    throw new Error("Need at least two relay URLs for multi-relay acceptance");
  }
  return parsed.urls;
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
  await expect(edit).toBeEnabled();
  await edit.click();
  const editor = page.locator('[contenteditable="true"][data-placeholder="Start writing…"]');
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(body, { delay: 5 });
  await page.getByRole("button", { name: /^Save$/ }).click();
  await expect(edit).toBeVisible({ timeout: 15_000 });
}

async function openSettings(page: Page) {
  await page.goto("/settings");
  await dismissOnboarding(page);
}

async function syncNow(page: Page) {
  // Prefer the settings-card Sync now (sets data-testid=sync-cycle-status).
  // Clear any stale success node first so we don't race a previous cycle's message.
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
  // Require a quiet outbox — "Idle/Syncing (outbox pending)" is not done.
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
        if (/^Synced$/i.test(phaseLine) || /^Idle$/i.test(phaseLine)) return "quiet";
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

test.describe.configure({ mode: "serial" });

test("Wave 3 MVP 15-step two-profile multi-relay acceptance", async ({
  browser,
}) => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const log = new AcceptanceStepLog(STEP_LOG);
  const fixtureDir = mkdtempSync(join(tmpdir(), "agentmem-e2e-"));
  const zipPath = writeSampleObsidianZip(fixtureDir);
  const relayUrls = loadRelayUrls();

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

    await log.run(1, "Open 0xMem without a mandatory hosted account", async () => {
      await pageA.goto("/");
      await expect(pageA.getByTestId("start-locally-cta")).toBeVisible();
      await expect(pageA.getByRole("button", { name: /Sign in/i }).first()).toBeDisabled();
    });

    await log.run(2, "Create a local knowledge vault", async () => {
      await startLocalGuest(pageA);
      const mode = await pageA.evaluate(() =>
        localStorage.getItem("agentmem:vault-persistence-mode"),
      );
      expect(mode).toBe("local");
      const userId = await pageA.evaluate(() =>
        localStorage.getItem("agentmem:last-vault-user-id"),
      );
      expect(userId).toMatch(/^acceptance:/);
    });

    await log.run(3, "Import existing Obsidian notes", async () => {
      await pageA.goto("/settings/portability");
      await dismissOnboarding(pageA);
      const [chooser] = await Promise.all([
        pageA.waitForEvent("filechooser"),
        pageA.getByRole("button", { name: /Import ZIP/i }).click(),
      ]);
      await chooser.setFiles(zipPath);
      await expect(
        pageA.getByRole("status").filter({ hasText: /Import:/i }),
      ).toBeVisible({ timeout: 20_000 });
      await pageA.goto("/vault/ideas/smoke.md");
      await expect(pageA.getByText(/Smoke|quantum notes/i).first()).toBeVisible({
        timeout: 15_000,
      });
    });

    await log.run(4, "Read and edit notes offline", async () => {
      await pageA.goto("/offline?note=journal/day-1.md");
      await expect(pageA.getByText(/Day 1|Offline editable/i).first()).toBeVisible({
        timeout: 15_000,
      });
      // Wait for view-mode Edit control before entering the editor — clicking
      // while the note shell is still mounting drops the edit session.
      const edit = pageA.getByRole("button", { name: /^Edit$/ });
      await expect(edit).toBeVisible({ timeout: 15_000 });
      await expect(edit).toBeEnabled();
      await edit.click();
      // Edit mode: contenteditable mounts empty, then NoteDocument's effect fills
      // visualHtml. Typing before "Day 1" is present races that fill and loses input.
      const editor = pageA.locator(
        '[contenteditable="true"][data-placeholder="Start writing…"]',
      );
      await expect(editor).toBeVisible({ timeout: 15_000 });
      await expect(editor).toContainText(/Day 1/);
      await editor.click();
      await pageA.keyboard.type("\nEdited offline on Profile A.\n");
      await pageA.getByRole("button", { name: /^Save$/ }).click();
      // Save is async (writeFile + refresh). Wait for view mode + persisted text
      // before any navigation or further offline/online transitions.
      await expect(edit).toBeVisible({ timeout: 15_000 });
      await expect(pageA.getByText(/Edited offline on Profile A/i)).toBeVisible({
        timeout: 15_000,
      });
      await pageA.goto("/vault/journal/day-1.md");
      await expect(pageA.getByText(/Edited offline on Profile A/i)).toBeVisible();
    });

    await log.run(5, "Search and navigate their knowledge graph", async () => {
      await pageA.goto("/");
      await pageA.getByLabel("Search notes").fill("quantum");
      await expect(pageA.getByText(/smoke/i).first()).toBeVisible({ timeout: 15_000 });
      await pageA.goto("/vault/graph");
      await expect(pageA.getByLabel("Interactive knowledge graph")).toBeVisible({
        timeout: 15_000,
      });
      await pageA.goto("/offline?view=graph");
      await expect(pageA.locator("body")).toContainText(/Connections|graph|note|smoke/i);
    });

    await log.run(6, "Connect a Nostr identity", async () => {
      await openSettings(pageA);
      await expect(pageA.getByText(/Nostr signer|Local key \(advanced\)/i).first()).toBeVisible({
        timeout: 20_000,
      });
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

    await log.run(7, "Configure relays", async () => {
      await enableRelaySync(pageA, relayUrls);
      for (const url of relayUrls) {
        await expect(pageA.getByText(url)).toBeVisible();
      }
    });

    await log.run(8, "Synchronise to another device", async () => {
      await createNoteViaRail(
        pageA,
        "sync/from-a.md",
        "Shared via relays for Profile B.",
      );
      await pageA.goto("/vault/sync/from-a.md");
      await expect(pageA.getByText(/Shared via relays for Profile B/i)).toBeVisible({
        timeout: 15_000,
      });

      await openSettings(pageA);
      await syncNow(pageA);
      await expect(pageA.getByText(/Sync cycle completed\./i)).toBeVisible({
        timeout: 15_000,
      });

      // Confirm at least one relay received ciphertext events
      const debug = await fetch("http://127.0.0.1:3199/events").then((r) => r.json()) as {
        relayA: { count: number; contents: string[] };
        relayB: { count: number; contents: string[] };
      };
      expect(debug.relayA.count + debug.relayB.count).toBeGreaterThan(0);
      const wire = [...debug.relayA.contents, ...debug.relayB.contents].join("\n");
      expect(wire.includes("Shared via relays for Profile B")).toBe(false);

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
      await syncNow(pageB);
      await expect(pageB.getByText(/Sync cycle completed\./i)).toBeVisible({
        timeout: 15_000,
      });

      // Retry pull once if needed
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await pageB.goto("/vault/sync/from-a.md");
        if (await pageB.getByText(/Shared via relays for Profile B/i).isVisible().catch(() => false)) {
          break;
        }
        await openSettings(pageB);
        await syncNow(pageB);
        await pageB.waitForTimeout(2000);
      }
      await pageB.goto("/vault/sync/from-a.md");
      await expect(pageB.getByText(/Shared via relays for Profile B/i)).toBeVisible({
        timeout: 15_000,
      });

      const idA = await pageA.evaluate(() =>
        localStorage.getItem("agentmem:last-vault-user-id"),
      );
      const idB = await pageB.evaluate(() =>
        localStorage.getItem("agentmem:last-vault-user-id"),
      );
      expect(idA).not.toBe(idB);
    });

    await log.run(9, "Resolve simultaneous offline edits", async () => {
      async function overwriteNoteOffline(
        page: Page,
        context: BrowserContext,
        path: string,
        body: string,
      ) {
        await context.setOffline(false);
        await page.goto(`/vault/${path}`);
        const editBtn = page.getByRole("button", { name: /^Edit$/ });
        await expect(editBtn).toBeVisible({
          timeout: 20_000,
        });
        await expect(editBtn).toBeEnabled();
        // Offline before Edit so relay pull cannot advance head mid-save.
        await context.setOffline(true);
        await editBtn.click();
        const editor = page.locator(
          '[contenteditable="true"][data-placeholder="Start writing…"]',
        );
        await expect(editor).toBeVisible({ timeout: 20_000 });
        // Wait for prior body (or any note text) so we don't replace an empty mount.
        await expect(editor).not.toBeEmpty();
        await editor.click();
        await editor.evaluate((el, text) => {
          el.innerHTML = `<p>${text}</p>`;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }, body);
        await page.getByRole("button", { name: /^Save$/ }).click();
        await expect(page.getByText(/vault_revision_conflict/i)).toHaveCount(0);
        await expect(editBtn).toBeVisible({
          timeout: 20_000,
        });
        await expect(page.getByText(body).first()).toBeVisible({ timeout: 10_000 });
      }

      // Divergent local heads while both devices cannot reach relays.
      await overwriteNoteOffline(pageA, contextA!, "sync/from-a.md", "conflict-body-from-A");
      await overwriteNoteOffline(pageB, contextB!, "sync/from-a.md", "conflict-body-from-B");

      await contextA!.setOffline(false);
      await contextB!.setOffline(false);
      await pageA.waitForTimeout(500);
      await pageB.waitForTimeout(500);

      await openSettings(pageA);
      await syncNow(pageA);

      await openSettings(pageB);
      await syncNow(pageB);

      // Cross-pull once more so each side sees the other's divergent branch.
      await openSettings(pageA);
      await syncNow(pageA);
      await openSettings(pageB);
      await syncNow(pageB);

      const conflictPanel = pageB.getByTestId("conflict-resolution-panel");
      if (!(await conflictPanel.isVisible().catch(() => false))) {
        await pageB.reload({ waitUntil: "domcontentloaded" });
        await dismissOnboarding(pageB);
        await openSettings(pageB);
        await syncNow(pageB);
      }
      await expect(conflictPanel).toBeVisible({ timeout: 60_000 });
      // Conflict UI must genuinely surface after simultaneous offline edits.
      await expect(
        pageB.getByText(/conflict|divergent|Keep both|Resolve/i).first(),
      ).toBeVisible({ timeout: 15_000 });
      await pageB.getByRole("button", { name: /Keep both/i }).first().click();
      await expect(conflictPanel).toBeHidden({ timeout: 30_000 });

      // Keep both preserves both profiles' edits (live note + sibling / both bodies).
      await pageB.goto("/vault/sync/from-a.md");
      const bodyB = pageB.locator("body");
      await expect(bodyB).toContainText(/conflict-body-from-[AB]/i, { timeout: 20_000 });
      await pageA.goto("/vault/sync/from-a.md");
      await expect(pageA.locator("body")).toContainText(/conflict-body-from-[AB]/i, {
        timeout: 20_000,
      });
      // Both distinct edit strings must still be present somewhere in vault UI after Keep both.
      const vaultTextA = await pageA.locator("body").innerText();
      const vaultTextB = await pageB.locator("body").innerText();
      const combined = `${vaultTextA}\n${vaultTextB}`;
      // After Keep both, at least one side shows A and one shows B (or both on one page).
      const hasA = /conflict-body-from-A/i.test(combined);
      const hasB = /conflict-body-from-B/i.test(combined);
      expect(hasA && hasB).toBe(true);
    });

    await log.run(10, "Configure Chutes", async () => {
      await pageA.goto("/settings/inference");
      await dismissOnboarding(pageA);
      await expect(
        pageA.getByText(/Acceptance stub|Chutes|Hosted|inference|BYOK/i).first(),
      ).toBeVisible({ timeout: 20_000 });

      const byok = pageA.getByRole("radio", { name: /Bring your own key|BYOK/i });
      await expect(byok).toBeVisible({ timeout: 15_000 });
      await byok.check();

      const providerSelect = pageA.locator("select").first();
      await expect(providerSelect).toBeVisible({ timeout: 10_000 });
      await providerSelect.selectOption("chutes");
      await expect(providerSelect).toHaveValue("chutes");

      await pageA.getByPlaceholder(/gpt-4o-mini|model/i).fill("acceptance-chutes-model");
      const apiKey = pageA.locator('input[type="password"]').first();
      await apiKey.fill("sk-acceptance-chutes-test-key");

      const consent = pageA.locator('input[type="checkbox"]').first();
      if (await consent.isVisible().catch(() => false)) {
        await consent.check();
      }

      await pageA.getByRole("button", { name: /Save BYOK/i }).click();
      await expect(
        pageA.getByText(/BYOK credentials saved|saved on this device|hint/i).first(),
      ).toBeVisible({ timeout: 20_000 });

      // Persist across reload.
      await pageA.reload({ waitUntil: "domcontentloaded" });
      await dismissOnboarding(pageA);
      await expect(pageA.getByText(/configured|hint|Chutes|••••/i).first()).toBeVisible({
        timeout: 20_000,
      });

      // Switch back to Hosted so later agent steps use the acceptance MockLanguageModelV3
      // stub (BYOK/Chutes credentials remain saved for the persistence assertion above).
      // Must select an *available* hosted provider (acceptance) and await a successful
      // Save before chat — saving unavailable `chutes` leaves client mode on byok and
      // chat hits llm.chutes.ai (401) instead of the stub (413991d / run 50249230599).
      const hosted = pageA.getByRole("radio", { name: /Hosted/i });
      await expect(hosted).toBeVisible({ timeout: 10_000 });
      await hosted.check();
      const providerSelectAfter = pageA.locator("select").first();
      await expect(providerSelectAfter).toBeVisible({ timeout: 10_000 });
      const values = await providerSelectAfter.locator("option").evaluateAll((opts) =>
        opts.map((o) => ({
          value: (o as HTMLOptionElement).value,
          text: o.textContent ?? "",
          disabled: (o as HTMLOptionElement).disabled,
        })),
      );
      const acceptance = values.find(
        (v) =>
          !v.disabled &&
          (/acceptance/i.test(v.text) || v.value === "acceptance"),
      );
      expect(
        acceptance,
        `expected an available acceptance hosted option; got ${JSON.stringify(values)}`,
      ).toBeTruthy();
      await providerSelectAfter.selectOption(acceptance!.value);
      await expect(providerSelectAfter).toHaveValue(acceptance!.value);
      const saveHosted = pageA.getByRole("button", { name: /^Save$/i }).first();
      await expect(saveHosted).toBeVisible({ timeout: 10_000 });
      await expect(saveHosted).toBeEnabled({ timeout: 10_000 });
      await saveHosted.click();
      await expect(
        pageA
          .getByText(/Hosted inference settings saved|Inference settings saved on this device/i)
          .first(),
      ).toBeVisible({ timeout: 20_000 });
      await expect(pageA.getByText(/PROVIDER_UNAVAILABLE|not configured on this server/i)).toHaveCount(
        0,
      );
    });

    await log.run(11, "Ask the agent a question about selected knowledge", async () => {
      await pageA.goto("/vault/ideas/smoke.md");
      const noteBody = await pageA.locator("body").innerText();
      const openAgent = pageA.getByLabel(/Open agent|Show agent/i);
      if (await openAgent.isVisible().catch(() => false)) await openAgent.click();
      const composer = pageA.getByPlaceholder(/Ask about your notes/i);
      await expect(composer).toBeVisible({ timeout: 15_000 });
      await composer.fill("What is this note about? Summarize the smoke ideas.");
      await pageA.getByLabel(/^Send$/).click();
      // Stub answer includes a marker that is NOT already on the note page.
      const stubMarker = "(acceptance stub)";
      expect(noteBody.includes(stubMarker)).toBe(false);
      await expect(pageA.getByText(stubMarker, { exact: false }).first()).toBeVisible({
        timeout: 90_000,
      });
      await expect(
        pageA.getByText(/Based on your selected knowledge|vault notes cover the smoke ideas/i).first(),
      ).toBeVisible({ timeout: 15_000 });
    });

    await log.run(12, "Create or update an atomic note through the agent", async () => {
      const composer = pageA.getByPlaceholder(/Ask about your notes/i);
      await composer.fill("Please create an atomic note summarizing acceptance.");
      await pageA.getByLabel(/^Send$/).click();
      // Substantial overwrite may require Approve; new-note creates may auto-run.
      const approve = pageA.getByRole("button", {
        name: /Approve( update| agent)?|Allow|Confirm/i,
      });
      if (await approve.first().isVisible({ timeout: 15_000 }).catch(() => false)) {
        await approve.first().click();
      }
      await expect(
        pageA
          .getByText(
            /Updated ideas\/smoke\.md|Acceptance stub atomic note|Acceptance stub update/i,
          )
          .first(),
      ).toBeVisible({ timeout: 90_000 });
      await pageA.goto("/vault/ideas/smoke.md");
      await expect(
        pageA.getByText(/Acceptance stub update for undo coverage/i).first(),
      ).toBeVisible({ timeout: 20_000 });
    });

    await log.run(13, "Inspect and reverse the change", async () => {
      await pageA.goto("/settings/agent");
      await dismissOnboarding(pageA);
      const reload = pageA.getByRole("button", { name: /^Reload$/i });
      if (await reload.isVisible().catch(() => false)) await reload.click();
      await expect(pageA.getByText(/Recent agent edits/i).first()).toBeVisible({
        timeout: 20_000,
      });
      await expect(pageA.getByText(/ideas\/smoke\.md/i).first()).toBeVisible({
        timeout: 20_000,
      });
      const undo = pageA.getByRole("button", { name: /Undo \(restore previous\)/i }).first();
      await expect(undo).toBeVisible({ timeout: 20_000 });
      await undo.click();
      // Wait on the panel's real completion signal — do NOT match ideas/smoke
      // (already on this page) or swallow the wait; early goto races the void undo.
      await expect(pageA.getByTestId("agent-edit-undo-restored")).toBeVisible({
        timeout: 15_000,
      });
      await pageA.goto("/vault/ideas/smoke.md");
      await expect(
        pageA.getByText(/Acceptance stub update for undo coverage/i),
      ).toHaveCount(0);
      await expect(pageA.getByText(/quantum notes/i).first()).toBeVisible({
        timeout: 15_000,
      });
    });

    await log.run(14, "Export the entire vault as ordinary Markdown", async () => {
      await pageA.goto("/settings/portability");
      const [download] = await Promise.all([
        pageA.waitForEvent("download"),
        pageA.getByRole("button", { name: /Export Markdown ZIP/i }).click(),
      ]);
      expect(download.suggestedFilename().toLowerCase()).toMatch(/\.zip$/);
      await download.saveAs(join(ARTIFACTS, download.suggestedFilename() || "vault-export.zip"));
    });

    await log.run(
      15,
      "Continue accessing knowledge with AI and relay services disabled",
      async () => {
        await openSettings(pageA);
        const syncToggle = pageA
          .locator("label")
          .filter({ hasText: /Enable relay sync/i })
          .locator("input");
        if (await syncToggle.isChecked()) {
          await syncToggle.uncheck();
        }
        await pageA.getByRole("button", { name: /Save settings/i }).click();

        // Disable AI / BYOK mode in settings when the control is present.
        await pageA.goto("/settings/inference");
        await dismissOnboarding(pageA);
        const hosted = pageA.getByRole("radio", { name: /Hosted/i });
        if (await hosted.isVisible().catch(() => false)) {
          await hosted.check();
          const saveHosted = pageA.getByRole("button", { name: /^Save$/i }).first();
          if (await saveHosted.isVisible().catch(() => false)) {
            await saveHosted.click().catch(() => undefined);
          }
        }

        // Load the note while online, then drop the browser network so reads/edits
        // exercise the local vault path (Playwright setOffline blocks navigations).
        await pageA.goto("/vault/ideas/smoke.md");
        await expect(pageA.getByText(/Smoke|quantum/i).first()).toBeVisible({
          timeout: 15_000,
        });
        await contextA!.setOffline(true);

        // Offline edit still works against IndexedDB without further navigations.
        // Same Edit readiness wait as step 4 (this step already waited post-Save).
        const editOffline = pageA.getByRole("button", { name: /^Edit$/ });
        await expect(editOffline).toBeVisible({ timeout: 15_000 });
        await expect(editOffline).toBeEnabled();
        await editOffline.click();
        const editor = pageA.locator(
          '[contenteditable="true"][data-placeholder="Start writing…"]',
        );
        await expect(editor).toBeVisible({ timeout: 15_000 });
        await expect(editor).toContainText(/Smoke|quantum/i);
        await editor.click();
        await editor.evaluate((el) => {
          el.innerHTML = `<p>Offline edit while AI and network are disabled.</p>`;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await pageA.getByRole("button", { name: /^Save$/ }).click();
        await expect(editOffline).toBeVisible({
          timeout: 20_000,
        });
        await expect(
          pageA.getByText(/Offline edit while AI and network are disabled/i).first(),
        ).toBeVisible({ timeout: 10_000 });

        const idA = await pageA.evaluate(() =>
          localStorage.getItem("agentmem:last-vault-user-id"),
        );
        const idB = await pageB.evaluate(() =>
          localStorage.getItem("agentmem:last-vault-user-id"),
        );
        expect(idA).not.toBe(idB);
        expect(idA).toMatch(/^acceptance:/);
      },
    );
  } finally {
    const results = log.finish();
    writeFileSync(
      join(ARTIFACTS, "mvp-15-step-results.json"),
      JSON.stringify(results, null, 2),
    );
    await contextA?.close();
    await contextB?.close();
  }
});
