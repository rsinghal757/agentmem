import { defineConfig, devices } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3110";

/**
 * Hardening Item 8: ordinary production build + real service workers.
 * Intentionally allows SW (unlike the 15-step acceptance config).
 */
export default defineConfig({
  testDir: "./acceptance",
  testMatch: [
    "**/production-hardening.e2e.ts",
    "**/v1-v2-hosted-resume.e2e.ts",
  ],
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 900_000,
  expect: { timeout: 60_000 },
  outputDir: "../artifacts/playwright-hardening-output",
  reporter: [
    ["list"],
    ["json", { outputFile: "../artifacts/e2e-hardening-results.json" }],
  ],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    serviceWorkers: "allow",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
