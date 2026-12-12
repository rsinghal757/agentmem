/**
 * Hardening Item 8 — ordinary production build + real Service Worker +
 * encrypted offline cold-start acceptance.
 *
 * Prerequisites: `bun run test:e2e:hardening` (builds/starts Next without
 * ACCEPTANCE_E2E / Clerk keys, allows real service workers).
 */
import { test, expect, type BrowserContext, type Page, type Response } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AcceptanceStepLog } from "../harness/step-log";
import {
  CHAT_IDB_NAME,
  CHAT_IDB_VERSION,
  CHAT_THREADS_STORE,
} from "@/lib/chat/indexeddb-storage";
import { VAULT_NOTE_ENVELOPE_PREFIX } from "@/lib/crypto/constants";
import {
  VAULT_IDB_NAME,
  VAULT_IDB_STORE,
  VAULT_IDB_VERSION,
} from "@/lib/vault/indexeddb-vault-schema";

const ARTIFACTS = join(process.cwd(), "artifacts");
const STEP_LOG = join(ARTIFACTS, "production-hardening-acceptance.log.md");
const PASSPHRASE = "hardening-offline-passphrase-item8";
const SECRET_NOTE_PATH = "encrypted/offline-cold-start.md";
const SECRET_PLAINTEXT =
  "HARDENING_SECRET_PLAINTEXT_NEVER_EXPOSE_WHILE_LOCKED_item8_xyz";
const COLLISION_NOTE_PATH = "collision/keep-original.md";
const COLLISION_ORIGINAL =
  "COLLISION_ORIGINAL_CONTENT_MUST_SURVIVE_raw_idb_xyz";
const COLLISION_OVERWRITE =
  "SHOULD_NOT_OVERWRITE_COLLISION_via_create_only_xyz";

function trackHttp500s(page: Page): { failures: string[]; dispose: () => void } {
  const failures: string[] = [];
  const onResponse = (res: Response) => {
    if (res.status() >= 500) {
      failures.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  };
  page.on("response", onResponse);
  return {
    failures,
    dispose: () => page.off("response", onResponse),
  };
}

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

async function waitForServiceWorkerReady(page: Page) {
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          if (!("serviceWorker" in navigator)) return "unsupported";
          try {
            const ready = await Promise.race([
              navigator.serviceWorker.ready.then(() => "ready"),
              new Promise<string>((resolve) =>
                setTimeout(() => resolve("timeout"), 5_000),
              ),
            ]);
            if (ready !== "ready") return ready;
            const reg = await navigator.serviceWorker.getRegistration("/");
            return reg?.active ? "active" : "registered-no-active";
          } catch (error) {
            return `error:${error instanceof Error ? error.message : String(error)}`;
          }
        }),
      { timeout: 90_000, intervals: [500, 1000, 2000] },
    )
    .toBe("active");
}

/** Client-side nav keeps the in-memory vault key; `page.goto` clears it. */
async function spaGoHome(page: Page) {
  if (new URL(page.url()).pathname === "/") {
    await dismissOnboarding(page);
    return;
  }
  const brand = page.getByRole("link", { name: /GizzNote/i }).first();
  const homeLink = page.locator('a[href="/"]').first();
  if (await brand.isVisible().catch(() => false)) {
    await brand.click();
  } else if (await homeLink.isVisible().catch(() => false)) {
    await homeLink.click();
  } else {
    // Offline / constrained shells may omit the brand link; soft-nav via history
    // when possible, otherwise accept a full navigation (session may clear).
    const navigated = await page.evaluate(() => {
      if (typeof window !== "undefined" && window.history.length > 1) {
        // Prefer Next.js client router when available.
        const nextLink = document.querySelector(
          'a[href="/"]',
        ) as HTMLAnchorElement | null;
        if (nextLink) {
          nextLink.click();
          return true;
        }
      }
      return false;
    });
    if (!navigated) {
      await page.goto("/");
    }
  }
  await page.waitForURL((url) => url.pathname === "/", { timeout: 15_000 });
  await dismissOnboarding(page);
}

/**
 * Full document navigations clear the in-memory vault key. Unlock via settings
 * UI, then return home with SPA navigation so the session stays unlocked.
 */
async function unlockAndStayInSpa(page: Page, passphrase: string) {
  const unlockPanel = page.getByTestId("vault-unlock-panel");
  if (await unlockPanel.isVisible().catch(() => false)) {
    await unlockVault(page, passphrase);
    return;
  }

  // Soft-nav to settings when possible; fall back to full goto + unlock.
  const settingsLink = page.locator('a[href="/settings"]').first();
  if (await settingsLink.isVisible().catch(() => false)) {
    await settingsLink.click();
    await page.waitForURL(/\/settings/, { timeout: 15_000 });
  } else {
    await page.goto("/settings");
  }
  await dismissOnboarding(page);
  await expect(page.getByTestId("vault-unlock-panel")).toBeVisible({
    timeout: 30_000,
  });
  await unlockVault(page, passphrase);
  await expect(page.getByText(/Enabled — unlocked/i)).toBeVisible({
    timeout: 30_000,
  });
}

async function createNoteViaRail(
  page: Page,
  path: string,
  body: string,
  options?: { passphrase?: string; preserveSession?: boolean },
) {
  const passphrase = options?.passphrase;
  const preserveSession = options?.preserveSession ?? Boolean(passphrase);

  if (passphrase) {
    await unlockAndStayInSpa(page, passphrase);
    await spaGoHome(page);
  } else if (!preserveSession) {
    await page.goto("/");
    await dismissOnboarding(page);
  } else if (new URL(page.url()).pathname !== "/") {
    await spaGoHome(page);
  } else {
    await dismissOnboarding(page);
  }

  await expect(page.getByText(/Vault encryption session is locked/i)).toHaveCount(
    0,
  );

  const deskInput = page.locator("#desk-new-note");
  if (await deskInput.isVisible().catch(() => false)) {
    await deskInput.fill(path);
    await page.getByRole("button", { name: "Create note" }).first().click();
  } else {
    await page.getByRole("button", { name: "New note" }).click();
    await page.getByLabel("New note path").fill(path);
    await page.getByRole("button", { name: "Create note" }).click();
  }
  await page.waitForURL(/\/vault\//, { timeout: 30_000 });
  const edit = page.getByRole("button", { name: /^Edit$/ });
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await edit.click();
  const editor = page.locator(
    '[contenteditable="true"][data-placeholder="Start writing…"]',
  );
  await expect(editor).toBeVisible({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(body, { delay: 5 });
  await page.getByRole("button", { name: /^Save$/ }).click();
  await expect(page.getByRole("button", { name: /^Edit$/ })).toBeVisible({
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
    timeout: 120_000,
  });
}

async function unlockVault(page: Page, passphrase: string) {
  const panel = page.getByTestId("vault-unlock-panel");
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await page.getByPlaceholder("Vault passphrase").fill(passphrase);
  await page.getByRole("button", { name: /^Unlock$/ }).click();
  await expect(panel).toBeHidden({ timeout: 180_000 });
}

/** Read a note row directly from the app's vault IndexedDB (not via UI decrypt). */
async function inspectRawVaultNote(page: Page, path: string) {
  return page.evaluate(
    async ({ dbName, version, storeName, notePath, envelopePrefix }) => {
      const userId = localStorage.getItem("agentmem:last-vault-user-id");
      if (!userId) {
        return { ok: false as const, reason: "missing_user" };
      }
      const key = `${userId}\0${notePath}`;
      const record = await new Promise<Record<string, unknown> | null>(
        (resolve, reject) => {
          const open = indexedDB.open(dbName, version);
          open.onerror = () => reject(open.error ?? new Error("idb_open"));
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.close();
              resolve(null);
              return;
            }
            const tx = db.transaction(storeName, "readonly");
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => {
              db.close();
              resolve((req.result as Record<string, unknown>) ?? null);
            };
            req.onerror = () => reject(req.error ?? new Error("idb_get"));
          };
        },
      );
      const content =
        typeof record?.content === "string" ? record.content : null;
      return {
        ok: true as const,
        userId,
        key,
        found: record != null,
        content,
        isEnvelope: Boolean(content?.startsWith(envelopePrefix)),
        contentLength: content?.length ?? 0,
      };
    },
    {
      dbName: VAULT_IDB_NAME,
      version: VAULT_IDB_VERSION,
      storeName: VAULT_IDB_STORE,
      notePath: path,
      envelopePrefix: VAULT_NOTE_ENVELOPE_PREFIX,
    },
  );
}

async function openAgentDock(page: Page) {
  const composer = page.getByPlaceholder(/Ask about your notes/i);
  if (await composer.isVisible().catch(() => false)) {
    return;
  }
  const toggle = page.getByRole("button", { name: /Show agent|Open agent/i });
  await expect(toggle).toBeVisible({ timeout: 15_000 });
  await toggle.click();
  await expect(composer).toBeVisible({ timeout: 15_000 });
}

/** List raw chat_threads rows from the app's real chat IndexedDB. */
async function inspectRawChatThreads(page: Page) {
  return page.evaluate(
    async ({ dbName, version, storeName }) => {
      const userId = localStorage.getItem("agentmem:last-vault-user-id");
      const mode =
        localStorage.getItem("agentmem:vault-persistence-mode") ?? "local";
      const expectedScopeId = userId ? `${userId}\0${mode}` : null;
      const rows = await new Promise<
        Array<{
          pk: string;
          scopeId: string;
          id: string;
          title: string;
          preview: string | null;
        }>
      >((resolve, reject) => {
        const open = indexedDB.open(dbName, version);
        open.onerror = () => reject(open.error ?? new Error("idb_open"));
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => {
            db.close();
            const all = (req.result as Array<Record<string, unknown>>) ?? [];
            resolve(
              all.map((row) => ({
                pk: String(row.pk ?? ""),
                scopeId: String(row.scopeId ?? ""),
                id: String(row.id ?? ""),
                title: String(row.title ?? ""),
                preview:
                  typeof row.preview === "string" ? row.preview : null,
              })),
            );
          };
          req.onerror = () => reject(req.error ?? new Error("idb_getAll"));
        };
      });
      const scoped = expectedScopeId
        ? rows.filter((row) => row.scopeId === expectedScopeId)
        : [];
      const foreign = expectedScopeId
        ? rows.filter((row) => row.scopeId !== expectedScopeId)
        : rows;
      return {
        userId,
        mode,
        expectedScopeId,
        allCount: rows.length,
        scoped,
        foreign,
      };
    },
    {
      dbName: CHAT_IDB_NAME,
      version: CHAT_IDB_VERSION,
      storeName: CHAT_THREADS_STORE,
    },
  );
}

/** Confirm a thread id is absent under a forged foreign account scope. */
async function inspectChatThreadUnderForeignScope(
  page: Page,
  threadId: string,
) {
  return page.evaluate(
    async ({ dbName, version, storeName, threadId: tid }) => {
      const userId = localStorage.getItem("agentmem:last-vault-user-id");
      const foreignScopeId = `foreign-guest:isolation-probe\0local`;
      const foreignPk = `${foreignScopeId}\0${tid}`;
      const ownScopeId = userId ? `${userId}\0local` : null;
      const ownPk = ownScopeId ? `${ownScopeId}\0${tid}` : null;
      const lookup = (pk: string | null) =>
        new Promise<boolean>((resolve, reject) => {
          if (!pk) {
            resolve(false);
            return;
          }
          const open = indexedDB.open(dbName, version);
          open.onerror = () => reject(open.error ?? new Error("idb_open"));
          open.onsuccess = () => {
            const db = open.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.close();
              resolve(false);
              return;
            }
            const tx = db.transaction(storeName, "readonly");
            const req = tx.objectStore(storeName).get(pk);
            req.onsuccess = () => {
              db.close();
              resolve(req.result != null);
            };
            req.onerror = () => reject(req.error ?? new Error("idb_get"));
          };
        });
      return {
        foreignScopeId,
        foundUnderForeignScope: await lookup(foreignPk),
        foundUnderOwnScope: await lookup(ownPk),
      };
    },
    {
      dbName: CHAT_IDB_NAME,
      version: CHAT_IDB_VERSION,
      storeName: CHAT_THREADS_STORE,
      threadId,
    },
  );
}

test.describe.configure({ mode: "serial" });

test("Hardening Item 8 — production build, real SW, encrypted offline cold-start", async ({
  browser,
}) => {
  mkdirSync(ARTIFACTS, { recursive: true });
  const log = new AcceptanceStepLog(STEP_LOG, {
    title:
      "0xMem Hardening Item 8 — production / real SW / encrypted offline cold-start",
    expectedTotal: 9,
  });

  let context: BrowserContext | null = null;
  let page: Page;

  try {
    context = await browser.newContext({ serviceWorkers: "allow" });
    page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const httpProbe = trackHttp500s(page);

    await log.run(
      1,
      "Ordinary production load + local vault (no ACCEPTANCE_E2E, no Clerk)",
      async () => {
        await page.goto("/");
        await expect(page.getByTestId("start-locally-cta")).toBeVisible({
          timeout: 30_000,
        });
        // Sign-in may be disabled or absent when Clerk keys are unset.
        const signIn = page.getByRole("button", { name: /Sign in/i }).first();
        if (await signIn.isVisible().catch(() => false)) {
          await expect(signIn).toBeDisabled();
        }

        await startLocalGuest(page);
        const mode = await page.evaluate(() =>
          localStorage.getItem("agentmem:vault-persistence-mode"),
        );
        expect(mode).toBe("local");
        const userId = await page.evaluate(() =>
          localStorage.getItem("agentmem:last-vault-user-id"),
        );
        expect(userId).toMatch(/^local-guest:/);
        expect(userId).not.toMatch(/^acceptance:/);
        expect(httpProbe.failures).toEqual([]);
      },
    );

    await log.run(2, "Real service worker registers and activates", async () => {
      // WorkspaceShell registers SW only in production NODE_ENV (next start).
      await page.goto("/");
      await dismissOnboarding(page);
      await waitForServiceWorkerReady(page);
      const swState = await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration("/");
        return {
          scope: reg?.scope ?? null,
          active: Boolean(reg?.active),
          scriptURL: reg?.active?.scriptURL ?? null,
        };
      });
      expect(swState.active).toBe(true);
      expect(swState.scriptURL).toMatch(/\/sw\.js/);
      // Warm the offline shell into the SW cache while still online.
      await page.goto("/offline");
      await dismissOnboarding(page);
      await expect(page.locator("body")).toBeVisible();
      expect(httpProbe.failures).toEqual([]);
    });

    await log.run(
      3,
      "Guest settings: agent folder permissions + exclusions (zero 500s)",
      async () => {
        await page.goto("/settings/agent");
        await dismissOnboarding(page);
        await expect(page.getByText(/Folder permissions/i).first()).toBeVisible({
          timeout: 20_000,
        });

        await page
          .getByLabel("Folder path for agent permission")
          .fill("private/hr");
        await page
          .getByLabel("Folder permission level")
          .selectOption("deny");
        await page.getByRole("button", { name: /Add folder rule/i }).click();
        await expect(page.getByText("private/hr").first()).toBeVisible({
          timeout: 10_000,
        });

        await page
          .getByLabel("Excluded note path or pattern")
          .fill("secrets/");
        await page.getByRole("button", { name: /Add exclusion/i }).click();
        await expect(page.getByText("secrets/").first()).toBeVisible({
          timeout: 10_000,
        });

        await page.reload({ waitUntil: "domcontentloaded" });
        await dismissOnboarding(page);
        await expect(page.getByText("private/hr").first()).toBeVisible({
          timeout: 15_000,
        });
        await expect(page.getByText("secrets/").first()).toBeVisible({
          timeout: 15_000,
        });
        expect(httpProbe.failures).toEqual([]);
      },
    );

    await log.run(
      4,
      "BYOK configuration + validate click (zero HTTP 500s from app)",
      async () => {
        await page.goto("/settings/inference");
        await dismissOnboarding(page);
        await expect(
          page.getByText(/Bring your own key|BYOK|Hosted|inference/i).first(),
        ).toBeVisible({ timeout: 20_000 });

        const byok = page.getByRole("radio", { name: /Bring your own key|BYOK/i });
        await expect(byok).toBeVisible({ timeout: 15_000 });
        await byok.check();

        const providerSelect = page.locator("select").first();
        await expect(providerSelect).toBeVisible({ timeout: 10_000 });
        await providerSelect.selectOption("chutes");
        await expect(providerSelect).toHaveValue("chutes");

        await page.getByPlaceholder(/gpt-4o-mini|model/i).fill("hardening-probe-model");
        const apiKey = page.locator('input[type="password"]').first();
        await apiKey.fill("sk-hardening-fake-key-not-live");

        const consent = page.locator('input[type="checkbox"]').first();
        if (await consent.isVisible().catch(() => false)) {
          await consent.check();
        }

        await page.getByRole("button", { name: /Save BYOK/i }).click();
        await expect(
          page.getByText(/BYOK credentials saved|saved on this device|hint/i).first(),
        ).toBeVisible({ timeout: 30_000 });

        // Validate exercises client probe + UI error/success path; must not 500.
        // Assert the real result/status message — never the idle "Validate key" button label.
        // Probe uses a 15s AbortSignal timeout so a hung provider cannot stall forever.
        const validateBtn = page.getByRole("button", { name: /^Validate key$/i });
        await expect(validateBtn).toBeEnabled({ timeout: 10_000 });
        await validateBtn.click();
        const validateOutcome = page
          .getByText(
            /API key looks valid for this provider\.|Could not reach the provider|rejected this API key|probe failed|Enter an API key to validate|Base URL is required|Invalid base URL|API key is empty|Model id is required/i,
          )
          .first();
        await expect(validateOutcome).toBeVisible({ timeout: 30_000 });
        // Explicit BYOK consent was exercised during save (checkbox checked above
        // when visible); success banner already asserted.

        await page.reload({ waitUntil: "domcontentloaded" });
        await dismissOnboarding(page);
        await expect(
          page.getByText(/configured|hint|Chutes|••••|BYOK/i).first(),
        ).toBeVisible({ timeout: 20_000 });
        expect(httpProbe.failures).toEqual([]);
      },
    );

    await log.run(
      5,
      "Enable local vault encryption + save encrypted note (raw IDB ciphertext)",
      async () => {
        await enableVaultEncryption(page, PASSPHRASE);
        // Still unlocked on /settings — SPA to desk and create while session is live.
        await createNoteViaRail(page, SECRET_NOTE_PATH, SECRET_PLAINTEXT, {
          preserveSession: true,
        });
        await expect(page.getByText(SECRET_PLAINTEXT).first()).toBeVisible({
          timeout: 20_000,
        });
        // Confirm wrap + enabled flag are persisted under the guest account.
        const binding = await page.evaluate(() => {
          const userId = localStorage.getItem("agentmem:last-vault-user-id");
          const keys = Object.keys(localStorage);
          const wrapKey = keys.find((k) => k.includes("0xmem.vault.wrapped-key"));
          const enabledKey = keys.find((k) =>
            k.includes("0xmem.vault.encryption-enabled"),
          );
          return {
            userId,
            wrapPresent: Boolean(wrapKey && localStorage.getItem(wrapKey!)),
            enabled: enabledKey ? localStorage.getItem(enabledKey!) : null,
          };
        });
        expect(binding.userId).toMatch(/^local-guest:/);
        expect(binding.wrapPresent).toBe(true);
        expect(binding.enabled).toBe("1");

        // Raw IndexedDB inspection of the app-written note record: ciphertext
        // envelope only — never the plaintext body at rest.
        const raw = await inspectRawVaultNote(page, SECRET_NOTE_PATH);
        expect(raw.ok).toBe(true);
        if (!raw.ok) throw new Error(raw.reason);
        expect(raw.found).toBe(true);
        expect(raw.isEnvelope).toBe(true);
        expect(raw.content?.startsWith(VAULT_NOTE_ENVELOPE_PREFIX)).toBe(true);
        expect(raw.content?.includes(SECRET_PLAINTEXT)).toBe(false);
        expect(httpProbe.failures).toEqual([]);
      },
    );

    await log.run(
      6,
      "Encrypted offline cold-start: fail-closed before unlock",
      async () => {
        // Lock in-memory session while still online, then go offline and hard-reload
        // from the service worker so runtime secrets are gone.
        await page.goto("/settings");
        await dismissOnboarding(page);
        const lockBtn = page.getByTestId("lock-vault-session");
        if (await lockBtn.isVisible().catch(() => false)) {
          await lockBtn.click();
          await expect(page.getByTestId("vault-unlock-panel")).toBeVisible({
            timeout: 15_000,
          });
        }

        await context!.setOffline(true);

        // Fresh navigation served by SW while offline (clears JS heap / session).
        await page.goto(`/offline?note=${encodeURIComponent(SECRET_NOTE_PATH)}`, {
          waitUntil: "domcontentloaded",
        });

        // Fail closed: unlock gate (or transient bind_required) — never plaintext.
        await expect
          .poll(
            async () => {
              const unlock = await page
                .getByTestId("vault-unlock-panel")
                .isVisible()
                .catch(() => false);
              if (unlock) return "unlock_required";
              const bind = await page
                .getByTestId("offline-encryption-bind-required")
                .isVisible()
                .catch(() => false);
              if (bind) return "bind_required";
              const body = await page.locator("body").innerText();
              if (body.includes(SECRET_PLAINTEXT)) return "LEAKED_PLAINTEXT";
              return "other";
            },
            { timeout: 60_000, intervals: [250, 500, 1000] },
          )
          .toMatch(/unlock_required|bind_required/);

        // If we briefly hit bind_required, wait for KeylessAccountScopeHost rebound → unlock.
        if (
          await page
            .getByTestId("offline-encryption-bind-required")
            .isVisible()
            .catch(() => false)
        ) {
          await expect(page.getByTestId("vault-unlock-panel")).toBeVisible({
            timeout: 60_000,
          });
        }

        const bodyLocked = await page.locator("body").innerText();
        expect(bodyLocked.includes(SECRET_PLAINTEXT)).toBe(false);
        await expect(page.getByTestId("vault-unlock-panel")).toBeVisible();
        await expect(
          page.getByText(/Unlock encrypted vault|vault passphrase/i).first(),
        ).toBeVisible();
      },
    );

    await log.run(
      7,
      "Unlock offline and read/edit encrypted note cleanly",
      async () => {
        // Still offline.
        await unlockVault(page, PASSPHRASE);
        await expect(page.getByText(SECRET_PLAINTEXT).first()).toBeVisible({
          timeout: 60_000,
        });

        const edit = page.getByRole("button", { name: /^Edit$/ });
        await expect(edit).toBeVisible({ timeout: 30_000 });
        await edit.click();
        const editor = page.locator('[contenteditable="true"]').first();
        await expect(editor).toBeVisible({ timeout: 20_000 });
        await editor.click();
        await page.keyboard.type("\nEdited while offline after unlock.\n");
        await page.getByRole("button", { name: /^Save$/ }).click();
        await expect(page.getByRole("button", { name: /^Edit$/ })).toBeVisible({
          timeout: 30_000,
        });
        await expect(
          page.getByText(/Edited while offline after unlock/i).first(),
        ).toBeVisible({ timeout: 20_000 });

        // Re-lock via reload while still offline — plaintext must disappear again.
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("vault-unlock-panel")).toBeVisible({
          timeout: 60_000,
        });
        const bodyAgain = await page.locator("body").innerText();
        expect(bodyAgain.includes(SECRET_PLAINTEXT)).toBe(false);
        expect(bodyAgain.includes("Edited while offline after unlock")).toBe(
          false,
        );
      },
    );

    await log.run(
      8,
      "App-written durable local chats persist in real IndexedDB (scoped)",
      async () => {
        // Keyless accountless build has no multi-account Clerk switch UI.
        // Write a chat through the app AgentDock UI (not a synthetic IDB put),
        // then inspect the app's real agentmem-chat store across reload + lock.
        // Full navigation is intentional: offline TopBar has no SPA home link,
        // and thread creation does not require an unlocked vault session.
        await context!.setOffline(false);
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await dismissOnboarding(page);
        await openAgentDock(page);

        const before = await inspectRawChatThreads(page);
        expect(before.userId).toMatch(/^local-guest:/);
        expect(before.expectedScopeId).toMatch(/\0local$/);
        const beforeIds = new Set(before.scoped.map((t) => t.id));

        await page.getByRole("button", { name: "New conversation" }).click();

        let createdThreadId: string | null = null;
        await expect
          .poll(
            async () => {
              const after = await inspectRawChatThreads(page);
              const created = after.scoped.filter((t) => !beforeIds.has(t.id));
              if (created.length === 0) return null;
              createdThreadId = created[0]!.id;
              return created[0]!.id;
            },
            { timeout: 20_000, intervals: [200, 500, 1000] },
          )
          .toBeTruthy();
        expect(createdThreadId).toBeTruthy();

        // Composer is present (app chat UI path), but we do not Send here:
        // vault encryption is configured and the session is locked after the
        // offline cold-start, so chat message writes refuse plaintext; the
        // hardening bake also has no LLM stub. Thread creation via
        // "New conversation" is the app-written durability proof.
        await expect(
          page.getByPlaceholder(/Ask about your notes/i),
        ).toBeVisible({ timeout: 10_000 });

        const mid = await inspectRawChatThreads(page);
        const created = mid.scoped.find((t) => t.id === createdThreadId);
        expect(created).toBeTruthy();
        expect(created!.scopeId).toBe(mid.expectedScopeId);
        expect(created!.title.length).toBeGreaterThan(0);
        // Account-scope isolation: thread is absent under a forged foreign scope.
        const isolation = await inspectChatThreadUnderForeignScope(
          page,
          createdThreadId!,
        );
        expect(isolation.foundUnderOwnScope).toBe(true);
        expect(isolation.foundUnderForeignScope).toBe(false);
        expect(mid.foreign).toEqual([]);

        // Tear down in-memory runtime secrets (lock vault session if present).
        await page.goto("/settings");
        await dismissOnboarding(page);
        const lockBtn = page.getByTestId("lock-vault-session");
        if (await lockBtn.isVisible().catch(() => false)) {
          await lockBtn.click();
          await expect(page.getByTestId("vault-unlock-panel")).toBeVisible({
            timeout: 15_000,
          });
        }

        await page.reload({ waitUntil: "domcontentloaded" });
        await dismissOnboarding(page);

        const persisted = await inspectRawChatThreads(page);
        expect(persisted.userId).toMatch(/^local-guest:/);
        expect(persisted.mode).toBe("local");
        expect(persisted.expectedScopeId).toBe(
          `${persisted.userId}\0local`,
        );
        const stillThere = persisted.scoped.find(
          (t) => t.id === createdThreadId,
        );
        expect(stillThere).toBeTruthy();
        expect(stillThere!.scopeId).toBe(persisted.expectedScopeId);
        expect(persisted.foreign).toEqual([]);

        const isolationAfter = await inspectChatThreadUnderForeignScope(
          page,
          createdThreadId!,
        );
        expect(isolationAfter.foundUnderOwnScope).toBe(true);
        expect(isolationAfter.foundUnderForeignScope).toBe(false);
      },
    );

    await log.run(
      9,
      "Create-only collision: Open existing / Choose another name (raw IDB intact)",
      async () => {
        await unlockAndStayInSpa(page, PASSPHRASE);
        await spaGoHome(page);

        await createNoteViaRail(page, COLLISION_NOTE_PATH, COLLISION_ORIGINAL, {
          preserveSession: true,
        });
        await expect(page.getByText(COLLISION_ORIGINAL).first()).toBeVisible({
          timeout: 20_000,
        });

        const beforeRaw = await inspectRawVaultNote(page, COLLISION_NOTE_PATH);
        expect(beforeRaw.ok).toBe(true);
        if (!beforeRaw.ok) throw new Error(beforeRaw.reason);
        expect(beforeRaw.found).toBe(true);
        expect(beforeRaw.isEnvelope).toBe(true);
        expect(beforeRaw.content?.includes(COLLISION_ORIGINAL)).toBe(false);
        expect(beforeRaw.content?.includes(COLLISION_OVERWRITE)).toBe(false);
        const sealedBefore = beforeRaw.content;
        expect(sealedBefore).toBeTruthy();

        // Attempt create-only at the same path via the desk UI.
        await spaGoHome(page);
        await expect(page.getByText(/Vault encryption session is locked/i)).toHaveCount(
          0,
        );
        const deskInput = page.locator("#desk-new-note");
        if (await deskInput.isVisible().catch(() => false)) {
          await deskInput.fill(COLLISION_NOTE_PATH);
          await page.getByRole("button", { name: "Create note" }).first().click();
        } else {
          await page.getByRole("button", { name: "New note" }).click();
          await page.getByLabel("New note path").fill(COLLISION_NOTE_PATH);
          await page.getByRole("button", { name: "Create note" }).click();
        }

        const collision = page.getByTestId("note-create-collision");
        await expect(collision).toBeVisible({ timeout: 15_000 });
        await expect(
          page.getByTestId("note-create-open-existing"),
        ).toBeVisible();
        await expect(
          page.getByTestId("note-create-choose-another"),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Open existing note" }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Choose another name" }),
        ).toBeVisible();

        await page.getByTestId("note-create-choose-another").click();
        await expect(collision).toHaveCount(0);

        // Raw IDB: existing encrypted note must be byte-identical (not overwritten).
        const afterRaw = await inspectRawVaultNote(page, COLLISION_NOTE_PATH);
        expect(afterRaw.ok).toBe(true);
        if (!afterRaw.ok) throw new Error(afterRaw.reason);
        expect(afterRaw.found).toBe(true);
        expect(afterRaw.content).toBe(sealedBefore);
        expect(afterRaw.content?.includes(COLLISION_OVERWRITE)).toBe(false);
        expect(afterRaw.content?.includes(COLLISION_ORIGINAL)).toBe(false);
        expect(afterRaw.isEnvelope).toBe(true);

        // Re-trigger collision and use Open existing note — UI decrypts original.
        if (await deskInput.isVisible().catch(() => false)) {
          await deskInput.fill(COLLISION_NOTE_PATH);
          await page.getByRole("button", { name: "Create note" }).first().click();
        } else {
          await page.getByRole("button", { name: "New note" }).click();
          await page.getByLabel("New note path").fill(COLLISION_NOTE_PATH);
          await page.getByRole("button", { name: "Create note" }).click();
        }
        await expect(page.getByTestId("note-create-collision")).toBeVisible({
          timeout: 15_000,
        });
        await page.getByTestId("note-create-open-existing").click();
        await page.waitForURL(/\/vault\//, { timeout: 30_000 });
        await expect(page.getByText(COLLISION_ORIGINAL).first()).toBeVisible({
          timeout: 20_000,
        });
        expect(httpProbe.failures).toEqual([]);
      },
    );

    httpProbe.dispose();
    expect(httpProbe.failures, `HTTP 5xx observed:\n${httpProbe.failures.join("\n")}`).toEqual(
      [],
    );
  } finally {
    log.finish();
    await context?.close();
  }
});
