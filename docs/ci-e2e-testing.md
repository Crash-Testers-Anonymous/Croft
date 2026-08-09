# CI: Playwright UI testing

The original testing backlog asked for two things in the Woodpecker pipeline:
1. Actually run the test suite and gate releases on it — **done**, see `.woodpecker.yml`'s `test`
   step (`npx vitest run`, wired into `git-tag-bump`'s `depends_on`).
2. A Playwright stage for UI/e2e testing against the real Dashboard — **done**, see `.woodpecker.yml`'s
   `e2e` step and `playwright.config.ts`/`e2e/smoke.spec.ts`.

## How it avoids needing docker-in-docker

The original scoping question here was "does this cluster's Kubernetes step executor allow
docker-in-docker for a `docker compose up`-style step?" — turned out to be moot. Every other check
in `.woodpecker.yml` operates on the repo checkout alone; Playwright needs a running Dashboard
backed by a running `core`, Postgres, and Redis, but none of that requires spinning up this
project's actual Docker images:

- **Postgres/Redis** are Woodpecker `services:` (top-level, pipeline-scoped sidecar containers —
  a native, unprivileged feature, not docker-in-docker).
- **`core` and `dashboard`** run as plain `node`/`next start` processes directly inside the `e2e`
  step's container, reusing the `build` step's already-compiled `dist`/`.next` output and hoisted
  `node_modules` from the shared pipeline workspace — the same thing `test` and
  `typecheck-dashboard` already do. `core` applies its own migrations on startup (see
  docs/SETUP.md), so no separate migration step is needed either.

This sidesteps the "is dind available" cluster-policy question entirely — no image builds, no
compose, no privileged step.

One gotcha worth flagging if this ever gets touched again: `packages/dashboard`'s `next.config.ts`
sets `output: 'standalone'` (for the production Docker image). Running `next start` against a
standalone build prints `⚠ "next start" does not work with "output: standalone" configuration` —
that warning is safe to ignore here specifically because the `e2e` step still has the full
workspace `node_modules` on disk (unlike the pruned image), so `next start` serves correctly
despite the warning. Don't "fix" this by switching to `node .next/standalone/server.js` — that
runs against the standalone build's own pruned `node_modules`, which is missing `ws` (see
`next.config.ts`'s own doc comment on why) and will fail at runtime the same way the production
Docker image would have without the Dockerfile's explicit `ws` copy step.

## Test scope: smoke-level, on purpose

`e2e/smoke.spec.ts` covers:
- The first-run "no account exists yet" owner-setup flow on `/login` (this is also how the test's
  own admin account gets seeded — no separate seed script).
- Creating one sample counter and one sample variable through their real forms, so the page-render
  sweep below exercises populated-state rendering too, not just empty tables.
- Every top-level Dashboard nav page, authenticated, asserting each responds with a non-error
  status and doesn't render Next's error boundary.

Deliberately NOT covered: deeper interaction flows (toggling a platform account through OAuth,
saving an integration's real config, exercising individual server actions beyond the two used for
seeding above). Those are real, valuable coverage, but need more elaborate seed data and are a
separate, higher-effort follow-up — this was scoped smoke-first because it's the highest
value-per-effort ratio and already catches the exact class of bug (a page silently 500ing from a
bad import or a broken server action) that showed up repeatedly during manual sanity passes this
project's history.

## Status

Not yet wired into `git-tag-bump`'s release gate — it runs and reports on every push/PR (`when:`
matches every other test/lint step), but isn't release-blocking yet. Once it's proven stable
across a handful of real pipeline runs, add `e2e` to `git-tag-bump`'s `depends_on` list the same
way `test`/`typecheck-dashboard`/etc. already are.
