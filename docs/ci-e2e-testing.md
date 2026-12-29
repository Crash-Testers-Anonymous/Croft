# CI: Playwright UI testing

CI runs on GitHub Actions. `.github/workflows/ci.yml` calls a shared `container-ci` workflow, which
runs `scripts/ci-test.sh` for every pull request and every push to `main`, inside the
`mcr.microsoft.com/playwright` image. The script stops at the first stage that fails, and that fails
the job:

1. Database migrations: `npm run db:generate` must not produce a change in `packages/db/drizzle/`.
2. `npm run build`.
3. Unit tests with coverage (`npm run test:coverage`; at least 40% of statements and lines, see
   `vitest.config.ts`).
4. Type check of `packages/dashboard`, which the root `tsconfig.json` does not cover.
5. `npm audit` of the production dependencies, high severity and above.
6. Playwright against a real Dashboard, see `playwright.config.ts` and `e2e/smoke.spec.ts`.

The integration tests (`npm run test:integration`) are not part of CI: they start their own Postgres
containers and need a Docker daemon.

The workflow builds only the images whose own package changed, or all of them when one of the
`shared-paths` in `ci.yml` changed (for example `packages/shared`, `packages/db` or
`package-lock.json`). `.github/workflows/desktop.yml` builds the installers of the desktop overlay app:
on pull requests that touch it, and for each release.

## How it avoids needing docker-in-docker

Playwright needs a running Dashboard backed by a running `core`, Postgres, and Redis, but none of
that requires spinning up this project's actual Docker images:

- **Postgres/Valkey** are sidecars of the test job (`test-services` in `ci.yml`), reachable on
  `localhost`.
- **`core` and `dashboard`** run as plain `node`/`next start` processes directly inside the test
  container, reusing the already-compiled `dist`/`.next` output of the build stage and the hoisted
  `node_modules`. `core` applies its own migrations on startup, so no separate migration step is
  needed either. The script waits for core's `/ready` and the Dashboard's `/api/health`, and prints
  both logs when something fails.

No image builds, no compose, no privileged step. The secrets the services need are random values made
for each run.

One gotcha worth flagging if this ever gets touched again: `packages/dashboard`'s `next.config.ts`
sets `output: 'standalone'` (for the production Docker image). Running `next start` against a
standalone build prints `⚠ "next start" does not work with "output: standalone" configuration` —
that warning is safe to ignore here specifically because the test container still has the full
workspace `node_modules` on disk (unlike the pruned image), so `next start` serves correctly
despite the warning. Don't "fix" this by switching to `node .next/standalone/server.js` — that
runs against the standalone build's own pruned `node_modules`, which is missing `ws` (see
`next.config.ts`'s own doc comment on why) and will fail at runtime the same way the production
Docker image would have without the Dockerfile's explicit `ws` copy step.

The Playwright version in the image tag (`test-container` in `ci.yml`) must match `@playwright/test`
in `package-lock.json`.

## Running it locally

Start the stack (`make up` or `make dev`) with an empty database, then run `npm run e2e`. It uses
`http://localhost:3000` unless `E2E_BASE_URL` says otherwise. The first test creates the owner
account, so it fails against an install that already has one.

## Test scope: smoke-level, on purpose

`e2e/smoke.spec.ts` covers:
- The first-run "no account exists yet" owner-setup flow on `/login` (this is also how the test's
  own admin account gets seeded — no separate seed script).
- Creating one sample counter and one sample variable through their real forms, so the page-render
  sweep below exercises populated-state rendering too, not just empty tables.
- The Dashboard pages in its `NAV_PAGES` list, authenticated, asserting each responds with a
  non-error status and doesn't render Next's error boundary. The list is kept by hand and does not
  have every page: add a new page to it.

Deliberately NOT covered: deeper interaction flows (toggling a platform account through OAuth,
saving an integration's real config, exercising individual server actions beyond the ones used for
seeding above). Those are real, valuable coverage, but need more elaborate seed data. Smoke-level has
the highest value-per-effort ratio and already catches a page silently 500ing from a bad import or a
broken server action.
