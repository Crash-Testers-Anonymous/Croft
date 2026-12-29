# CODEMAP

Read this before scanning the codebase. It's a map, not a tutorial — skim
the section for the package(s) you're touching, then jump straight to the
listed files instead of exploring.

For historical phase context and per-phase agent prompts, see the phase
comments in commit history and the architectural notes under `docs/`.
For the plugin manifest format, see `docs/develop/plugin-files.md`.
For local setup, see `docs/install/setup-guide.md`.

## One-paragraph architecture

Every service is a dumb pipe: it normalizes platform/integration events into
a shared `StreamEvent` schema (`packages/shared/src/types.ts`) and publishes
to a Redis Stream (`streamtool:events`, `packages/shared/src/redis-bus.ts`).
`core` is the **only** service with business logic — trigger evaluation,
action execution, a Streamer.bot v0.2-compatible WS server, and the REST API
the Dashboard talks to. Everything else is either a connector (Twitch,
YouTube, TikTok, or one of a dozen `integrations`) that turns platform events
into `StreamEvent`s, or a consumer (`tts`, `ai`, `overlays`) that reacts to
them. Postgres (via Drizzle ORM, `packages/db`) is the only persistent store;
Redis is transport + ephemeral state only. **Single-tenant by design**: one
install serves exactly one broadcaster, so nothing in the schema or query
layer is scoped by tenant/channel — see `schema.ts`'s own header comment
before "helpfully" adding one.

```
Platform/3rd-party events → connector packages → Redis Stream (StreamEvent)
                                                        ↓
                                    core (triggers, actions, REST/WS API)
                                                        ↓
                        tts / ai / overlays / public-api (react + surface)
                                                        ↓
                                    dashboard (Next.js UI, talks to core's REST API)
```

## Package map

| Package | Port | Role | Has business logic? |
|---|---|---|---|
| `shared` | — | `StreamEvent`/`EventType` schema, plugin SDK interfaces, crypto (AES-256-GCM), Redis bus, logger, metrics, otel. Every other package depends on this. | No — contracts only |
| `db` | — | Drizzle ORM schema (45 tables) + migrations, Postgres client factory | No — data layer only |
| `core` | 4000 | Trigger evaluation, action execution, Streamer.bot v0.2 WS server, REST API, plugin discovery/loading | **Yes — the only one** |
| `twitch` | 4001 | EventSub, chat, moderation, predictions/polls/hype train | No |
| `youtube` | 4002 | Live Chat API polling, superchats, memberships, timed bans | No |
| `tiktok` | 4003 | tiktok-live-connector wrapper (gifts, likes, shares) | No |
| `integrations` | 4004 | StreamElements, Pulsoid, Ko-fi, Patreon, PayPal, Throne, OBS WS, VTube Studio, OSC, MIDI, Discord, DonorDrive (also covers Extra Life/St Jude PLAY Live), CrowdControl, TITS, Voicemod, Minecraft (RCON), Audioström LiveProfessor (OSC), Behringer/Midas X32 (OSC, up to 2 consoles), generic WS/HTTP-poll | No |
| `tts` | 4005 | TTS/SFX/media playback queue (Azure, ElevenLabs, Google, Piper engines) | No |
| `ai` | 4006 | Ollama/OpenAI-compatible persona/commentary/moderation-assist system | No |
| `overlays` | 4007 | Browser-source overlay WS server + `streamtool.js` (alerts, bingo, raffles/polls, tip cup, counters, clips, credits, game queue, chat-box + chat-box-horizontal) | No |
| `public-api` | 4008 | Standalone viewer-facing points/leaderboard/song-request API, Twitch OAuth | No |
| `kick` | 4009 | Kick webhook receiver (chat/follow/subscribe events), outbound chat send, BYO-app OAuth — ⚠️ best-effort/unverified against a live Kick account, see `packages/kick/src/auth.ts` | No |
| `dashboard` | 3000 | Next.js web UI — talks to `core`'s REST API, owns auth/users/permission levels | UI-side only |
| `electron-overlay` | — | Optional desktop always-on-top overlay windows. Not containerized, not in docker-compose. | No |

## Where to start for a given task

- **"Add a new trigger/action step"** → `packages/core/src/plugins/builtin/`
  (built-in steps) or write an `action-step` plugin (see `docs/develop/plugin-files.md`).
  Wire into `packages/core/src/plugins/dispatch.ts` if it needs a new
  platform-targeted dispatch.
- **"Add a new EventType"** → `packages/shared/src/types.ts` (`EventType`
  union). Every consumer that pattern-matches on `type` needs updating.
- **"Add a new platform/integration connector"** → copy the shape of an
  existing one in `packages/integrations/src/integrations/` (simple
  webhook/poll) or `packages/twitch|youtube|tiktok|kick/src/` (full platform).
  Must implement `PlatformConnector` or `Integration` from
  `packages/shared/src/plugin.ts`.
- **"Add/change a DB table"** → `packages/db/src/schema.ts`, then
  `npm run db:generate` at repo root (writes a migration under
  `packages/db/drizzle/`). `core` applies pending migrations itself on
  startup — no manual step in dev.
- **"Change something in the Dashboard"** → `packages/dashboard/app/`
  (Next.js App Router), `(dashboard)` route group for the authenticated
  UI, `lib/` for API client + auth helpers. Reads `AGENTS.md` in that
  package first — it warns this Next.js version has training-data-breaking
  changes; check `node_modules/next/dist/docs/` before assuming API shape.
- **"Debug an event not reaching core"** → check the Redis stream directly
  (`streamtool:events`, consumer group read loop in
  `packages/shared/src/redis-bus.ts`), then `packages/core/src/executor.ts`
  (`handleInboundEvent`) and `packages/core/src/logging.ts`.
- **"Chat message / event-log row is missing or delayed"** →
  `packages/core/src/logging.ts` decides whether to log it;
  `packages/core/src/write-batcher.ts` (H3 — buffers chat_messages/events
  inserts and active_viewers presence touches, flushed as one multi-row
  statement every `CORE_WRITE_BATCH_INTERVAL_MS` (default 500ms) instead
  of per-message) is why it can lag up to that interval behind — not a bug,
  see that file's own doc comment.
- **"TTS/SFX not playing"** → `packages/tts/src/queue.ts` (queue logic),
  `packages/tts/src/engines/` (per-provider adapters), `playback.ts`.
- **"Overlay not updating"** → `packages/overlays/src/ws-server.ts` +
  `packages/overlays/src/registry.ts`; the client-side lives in
  `packages/overlays/public/` (served as `streamtool.js`).
- **"Auto-moderation rule not tripping / warning system"** →
  `packages/core/src/plugins/builtin/automod.ts` (`findTrippedRule`, the
  7 rule types, the warnings-before-real-action gating) and
  `packages/core/src/repo/automod.ts` (CRUD + Redis-backed warning
  counters). Dashboard: `packages/dashboard/app/(dashboard)/automod/`.
- **"SSO/OIDC login"** → `packages/dashboard/lib/auth/oidc.ts` (generic
  `openid-client` discovery/PKCE — NOT Keycloak-specific despite the
  historical name; works with any compliant provider). Routes:
  `/api/auth/oidc/{start,callback}`.

## Conventions

- npm workspaces monorepo (**not** pnpm/yarn), one package per service under
  `packages/`.
- Biome for lint/format: `npm run lint`, `npm run lint:fix`. CI fails on
  lint errors.
- TypeScript project references: `npm run build` at repo root, or
  `npm run build --workspace @streamtool/<name>` for one package.
- Conventional Commits enforced by a commit-msg hook (feat/fix/docs/style/
  refactor/perf/test/chore/ci/build/revert).
- Every service: Node 24 Alpine, multi-stage Dockerfile, health check on
  `GET /health` — copy an existing `packages/<x>/Dockerfile` as template.
- Tests are Vitest, colocated as `*.test.ts` next to the source file. Run
  `npm run test` (unit) or `npm run test:integration`
  (`vitest.integration.config.ts` — needs testcontainers/Postgres).
  **Timeout is 20s, not the 5s default** — see `vitest.config.ts`'s comment
  on why (bcrypt cost + CI CPU contention cascading timeouts).
- `.woodpecker.yml` already has docker-build-push + docker-tag-release
  wired for every existing service — don't touch CI unless adding a new
  deployable service.
- Plugin loading: of the four types in `packages/shared/src/plugin.ts`
  (`platform`, `integration`, `action-step`, `feature`), **two are actually
  loaded at runtime, each from its own directory**: `action-step` by `core`
  from `plugins/` (see `packages/core/src/plugins/discovery.ts`'s
  `LOADABLE_TYPES`) and `integration` by the `integrations` service from
  its own separate `user-integrations/` volume (see
  `packages/integrations/src/user-integrations.ts`) — the two directories
  are deliberately not shared. `platform` and `feature` show up in the
  Dashboard's Plugins page but aren't wired to a loading slot yet.
- Any `action-step` or `integration` plugin manifest **must** declare a
  `checksum` (SHA-256 of its entry file) or the loading service refuses to
  load it — see `docs/develop/plugin-files.md`.

## Gotchas worth knowing before you touch them

- `packages/db/src/run-migrations.ts` is imported via a separate subpath
  (`@streamtool/db/run-migrations`), not the main barrel — Turbopack chokes
  bundling it into the dashboard's build otherwise. Don't "clean up" that
  import into the barrel export.
- `db-push`/`db-migrate` in the Makefile run inside a throwaway `core`
  container, not on the host — postgres has no port published to the host.
  `--workdir /repo/packages/db` matters because drizzle-kit/migrate.ts
  resolve `./drizzle` relative to cwd, and core's image WORKDIR is `/repo`.
- `vitest.config.ts` aliases `@streamtool/*` workspace imports straight to
  `src/`, not `dist/` — otherwise tests silently run against a stale build.
  If you add a new subpath export to `shared`, the regex alias already
  covers it generically; no new alias entry needed.
- `packages/dashboard` has its own `AGENTS.md`/`CLAUDE.md` warning that this
  Next.js version differs from training data — read it before writing
  Dashboard code.
- `moderation.flag` (from `ai`'s moderation-assist persona toggle) doesn't
  itself act — it's just a flag. A Dashboard-configured action with
  `mod.timeout`/`mod.ban`/`mod.delete_message` steps is what actually
  performs moderation. This is separate from the rule-based auto-mod
  engine (`automod_rules`/`automod.check`), which DOES act directly
  (after a configurable warning threshold) — the two systems are
  independent and can run simultaneously; see
  `packages/core/src/plugins/builtin/automod.ts`.
- Generic/open-ended connections (websocket-client, http-poll) don't get a
  fixed `EventType` — the streamer-configured logical event type lives in
  `data.eventType`/`data.instanceName` instead, since the fixed `EventType`
  union can't enumerate arbitrary third-party services in advance.
- `packages/overlays` has NO generic static-file passthrough for
  `public/` — every top-level asset served directly (not under
  `public/overlays/<name>/`) needs its own explicit Express route in
  `packages/overlays/src/http.ts` (see `/streamtool.js` and `/emotes.js`).
  Dropping a new shared client-side module into `public/` and just
  referencing it via `<script src="/whatever.js">` will 404 until a route
  is added — this bit a real merge once, caught only by live-deploying
  and curling the overlay's own script src.
- If you ever work across multiple `git worktree`s of this repo in
  parallel (e.g. subagents each on their own branch), do **not** symlink a
  worktree's `node_modules` straight at the main checkout's
  `node_modules` — its `@streamtool/*` workspace symlinks resolve
  relative to the *physical* location of `node_modules`, not the
  worktree, silently building/testing against the main checkout's
  `packages/db` (etc.) instead of the worktree's own schema/type changes.
  Give each worktree a REAL `node_modules` (copy, not symlink) with its
  own `@streamtool/*` symlinks pointing at absolute in-worktree paths.

## Full-text references

- `packages/shared/src/types.ts` — `StreamEvent`, `Platform` (22 values,
  includes `minecraft`/`kick`), `EventType` (24 values), `UserLevel`.
- `packages/shared/src/plugin.ts` — `PluginManifest`, `PlatformConnector`,
  `Integration`, plugin SDK contracts.
- `packages/db/src/schema.ts` — all 45 Postgres tables (users, actions,
  triggers, actionSteps, variables, counters, chatMessages, events,
  overlays, tipCup*, ttsQueueHistory, sfxLibrary, personas, personaMemory,
  integrations, platformAccounts, loyaltyPoints/Ledger, songRequests,
  raffles/polls/bingo, quotes, plugins, websocketClientInstances,
  httpPollInstances, twitchChannelPointRewards, youtubeTimedBans,
  clipUploads, creditsConfig, automodRules, gameQueueConfig/Entries...).
- `docs/operate/observability.md` — metrics/otel wiring.
- `docs/develop/redis-streams.md` — why events moved from pub/sub to
  Streams (consumer groups, DLQ, replay).
- `docs/a3-core-service-split-plan.md` — future core service split plan
  (not yet implemented — core is still monolithic).
