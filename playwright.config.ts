import { defineConfig, devices } from '@playwright/test';

/**
 * Smoke-level Dashboard e2e — see docs/develop/ci-tests.md for the scoping decisions behind this
 * (why smoke-level first, why no docker-in-docker, why no seed script). CI (scripts/ci-test.sh,
 * run by .github/workflows/ci.yml in the Playwright image) starts `core` and `dashboard` itself as
 * plain `node`/`next start` processes against Postgres/Valkey sidecars, then points this config at
 * the result via E2E_BASE_URL.
 * Locally, run `npm run e2e` after `docker compose up` (or `make dev`) — it defaults to the
 * dashboard's usual local port.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false, // tests share one Postgres/one seeded owner account — see e2e/smoke.spec.ts
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  // 'list' unconditionally — 'dot' (the common CI default) prints one character per test and
  // nothing else, which reads as "did anything even run?" in a Woodpecker step log. 'list' prints
  // every test's full name and pass/fail as it runs, same as running locally.
  reporter: 'list',
  timeout: 30_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
