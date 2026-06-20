# CI: Playwright UI testing — design questions, not yet implemented

Backlog item #10 (see `TESTING_BACKLOG.md`) asked for two things in the Woodpecker pipeline:
1. Actually run the test suite and gate releases on it — **done**, see `.woodpecker.yml`'s `test`
   step (`npx vitest run`, wired into `git-tag-bump`'s `depends_on`).
2. A Playwright stage for UI/e2e testing against the real Dashboard — **not done**. This doc is
   the scoping for that second half, explicitly called out by the repo owner as something to
   design deliberately rather than bolt on.

## Why this doesn't have an obvious "just add a step" answer

Every other check in `.woodpecker.yml` operates on the repo checkout alone (lint reads source,
`vitest run` mocks its dependencies, Trivy reads the filesystem). Playwright needs something
qualitatively different: a **running Dashboard, backed by a running `core`, Postgres, and Redis**,
reachable over HTTP, before a single test can execute. That's a different category of CI job.

Open questions, in the order they need deciding:

### 1. What does "a running stack in CI" mean on this cluster?

Woodpecker here runs the Kubernetes step executor (see `.woodpecker.yml`'s comment on why the
`docker-*` steps are staggered into two waves — "every step is its own pod"). Two real options:

- **`docker compose up` inside a CI step.** Needs a docker-in-docker (or a mounted host socket)
  capable step image, which the Kubernetes executor may or may not be configured to allow — this
  is a cluster-policy question, not a repo-code one. If it's allowed, the step brings up
  `postgres`, `redis`, `core`, `dashboard` (the minimum needed for Playwright to hit real pages —
  `twitch`/`youtube`/`tiktok`/etc. probably aren't needed for most Dashboard UI flows and can stay
  down, keeping the stack smaller/faster than a full `make up`).
- **A dedicated `ci-templates.i.ctz.fyi` template** (matching how `docker-build-push` /
  `docker-tag-release` / `git-tag-bump` already work) — e.g. something like
  `compose-up-and-test`, taking a compose file + a list of services to wait healthy + a test
  command to run against it. This keeps the "how do we run a throwaway stack in this cluster's CI"
  knowledge centralized in the template service instead of duplicated per-repo, matching the
  pattern every other step here already follows. **This is out-of-repo work** — scoping it is a
  ci-templates.i.ctz.fyi conversation, not something this repo's `.woodpecker.yml` can resolve
  alone.

Recommendation: ask in the ci-templates repo/channel whether docker-in-docker is available to
Woodpecker steps on this cluster before designing either path further — it decides which of the
two is even on the table.

### 2. What do the Playwright tests actually cover?

No Playwright test files exist in this repo yet (checked — `find . -iname "*.spec.ts"` under
`packages/dashboard` returns nothing, and there's no `@playwright/test` dependency anywhere in the
workspace). This isn't just a CI-wiring task, it's also greenfield test authoring. Worth deciding
scope before writing the CI step around it:

- Smoke-level only (does `/login`, `/actions`, `/commands`, `/platforms` render without 500s,
  can a local-auth login succeed) — cheap, fast, catches the class of bug this session hit
  repeatedly (a page silently 500ing because of a bad import or a broken server action).
- Real interaction flows (create a command, toggle a platform account, save an integration) —
  much higher value, much higher authoring cost, and needs seeded test data (a throwaway Postgres
  with a known admin user, not a blank one) since most Dashboard pages require auth.

Recommendation: start smoke-level. It's the highest value-per-effort ratio and is exactly the kind
of regression this session's login/plugins/chat-command bugs would have been caught by, without
needing to author dozens of interaction scripts up front.

### 3. Where do test credentials/seed data come from?

Every meaningful Dashboard page requires a logged-in session (see `packages/dashboard/app/login/
page.tsx`'s `needsSetup` bootstrap flow). A CI run needs either:
- A migration + a scripted first-admin creation (`createFirstAdmin`, already exists at
  `packages/dashboard/lib/auth/local.ts` — reusable directly, no new code needed there), run once
  the throwaway stack is up and before Playwright starts, or
- A fixture/seed SQL file checked into the repo, restored into the throwaway Postgres on startup.

The first option reuses more existing code and needs no new fixture-maintenance burden — probably
the better default unless the interaction-flow tests (see above) need more seeded state than "an
admin exists" (test actions, test platform accounts, etc.), in which case a proper seed script
becomes worth it.

## Suggested next step

Not a `.woodpecker.yml` change — a short conversation (repo owner + whoever owns
ci-templates.i.ctz.fyi) covering the three questions above, specifically #1 first since it gates
whether this is even a same-repo change or needs new CI infrastructure. Once that's answered, the
actual implementation (a handful of smoke-level `*.spec.ts` files + one new pipeline step) is
comparatively small.
