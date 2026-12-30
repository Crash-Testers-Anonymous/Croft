import { expect, test } from '@playwright/test';

/**
 * Smoke-level only, per docs/develop/ci-tests.md's scoping decision — does every major Dashboard
 * page render without a 500, and does the first-run owner setup → login round trip work. Not
 * interaction-flow coverage (creating actions, toggling integrations, etc.) — that's real, but
 * needs seeded test data and is a separate, higher-effort follow-up.
 *
 * Runs against a freshly-migrated, empty Postgres (see scripts/ci-test.sh and
 * playwright.config.ts's own doc comment) — so the login page's built-in "no account exists yet"
 * setup form IS the seed mechanism, exercised as a real user flow rather than a bypass script.
 */

const NAV_PAGES = [
  '/',
  '/actions',
  '/commands',
  '/timers',
  '/variables',
  '/platforms',
  '/integrations',
  '/plugins',
  '/overlays',
  '/pokeball',
  '/tts',
  '/clips',
  '/personas',
  '/rewards',
  '/loyalty',
  '/counters',
  '/bingo',
  '/raffles',
  '/queue',
  '/game-effects',
  '/game-effects/guests',
  '/polls',
  '/raffle-poll-history',
  '/automod',
  '/chatlog',
  '/analytics',
  '/settings',
  '/users',
];

test('first-run setup creates the owner account and logs in', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByText('No account exists yet')).toBeVisible();

  await page.locator('#username').fill('e2e-owner');
  await page.locator('#password').fill('e2e-test-password-123');
  await page.getByRole('button', { name: 'Create admin account' }).click();

  await expect(page).toHaveURL('/');
  await expect(page.getByText('e2e-owner')).toBeVisible();
});

test('someone waiting for approval can sign out', async ({ page }) => {
  const signIn = async (username: string) => {
    await page.goto('/login');
    await page.locator('#username').fill(username);
    await page.locator('#password').fill('e2e-test-password-123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL('/');
  };
  await signIn('e2e-owner');
  await page.goto('/users');
  await page.locator('#username').fill('e2e-waiting');
  await page.locator('#password').fill('e2e-test-password-123');
  await page.locator('#role').selectOption('noaccess');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('cell', { name: 'e2e-waiting' })).toBeVisible();
  await page.context().clearCookies();

  await signIn('e2e-waiting');
  await expect(page.getByText('pending approval')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test.describe('authenticated pages render without a server error', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    // Reuses the owner account the previous test created — `workers: 1` + serial mode
    // (playwright.config.ts) guarantees that test already ran against the same Postgres.
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('/login');
    await page.locator('#username').fill('e2e-owner');
    await page.locator('#password').fill('e2e-test-password-123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL('/');

    // Sample data via the real create forms (not a raw DB seed) — deliberately: this exercises
    // the actual creation flows for real while also giving the page-render sweep below something
    // to render besides every page's empty state, which is a distinct (and previously untested)
    // code path from "table has zero rows."
    await page.goto('/counters');
    await page.locator('#f1_Name').fill('Deaths');
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Deaths')).toBeVisible();

    await page.goto('/variables');
    await page.locator('#f2_Key').fill('hype_level');
    await page.locator('#f4_Value').fill('42');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('hype_level')).toBeVisible();

    await context.storageState({ path: 'e2e/.auth-state.json' });
    await context.close();
  });

  for (const path of NAV_PAGES) {
    test(`GET ${path}`, async ({ browser }) => {
      const context = await browser.newContext({ storageState: 'e2e/.auth-state.json' });
      const page = await context.newPage();
      const response = await page.goto(path);
      expect(response?.status(), `${path} returned ${response?.status()}`).toBeLessThan(400);
      // A caught Server Component error still returns 200 but renders Next's error boundary —
      // catches the exact class of bug (bad import, broken server action) this session hit
      // repeatedly, that an HTTP status check alone would miss.
      await expect(page.getByText('Application error')).not.toBeVisible();
      await context.close();
    });
  }
});
