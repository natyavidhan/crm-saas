import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests run against a running stack (web app + worker + PostgreSQL + Redis):
 *   npm run dev & npm run worker   (or the Docker Compose stack)
 *   E2E_BASE_URL=http://localhost:3000 npm run test:e2e
 * Each run registers a brand-new organisation, so tests never depend on or alter demo data.
 * Platform email must be in sandbox mode (PLATFORM_MAIL_TRANSPORT=log) on the same machine:
 * verification and invitation links are read from E2E_OUTBOX_DIR (default .data/outbox).
 */
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 10 * 60_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: ".data/e2e-results",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    viewport: { width: 1440, height: 960 },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 960 } } }],
});
