# Environment Variables

Full reference for `.env` (Docker Compose). For the Kubernetes/Helm
equivalent, see [Helm Values Reference](helm-values.md) — the two
are similar but not identical (Helm splits secrets differently and some
Compose-only vars don't apply). Source of truth if this drifts:
`docker-compose.yml` + `.env.example` at the repo root.

## TL;DR — what do I actually need to fill in?

**To make `make up` / `make dev` run at all, you need exactly six values.**
`docker compose` resolves variable interpolation for the *entire* file
before starting anything, so even though some of these only matter to one
specific service, all six must be set or the command fails immediately and
names the missing ones:

```bash
openssl rand -base64 32   # -> SECRETS_KEY
openssl rand -base64 32   # -> SERVICE_TOKEN
openssl rand -base64 32   # -> CORE_WS_TOKEN
openssl rand -hex 32      # -> OVERLAYS_TOKEN
openssl rand -base64 32   # -> DASHBOARD_SESSION_SECRET
openssl rand -base64 32   # -> PUBLIC_API_SESSION_SECRET
```

Paste all six into `.env`. **Everything else in this doc is optional and
can be filled in later** — sensible defaults or a fully-working "off" state
cover the rest, including Postgres/Redis credentials, the AI provider,
OIDC SSO, and every viewer-facing `public-api`
value. Platform connections (Twitch/YouTube/TikTok credentials) are never
env vars at all — see [§ NOT set as env vars](#not-set-as-env-vars).

## How a value in `.env` reaches a service

`docker-compose.yml` hands each service only the variables it names. A
variable in `.env` that the Compose file does not name **has no effect**, and
nothing warns you. The ones below marked † are read by the code but not named
there. Set those in a
`docker-compose.override.yml` next to `docker-compose.yml`, on the service that
reads them:

```yaml
services:
  core:
    environment:
      CORE_MAX_CONCURRENT_EVENTS: "64"
```

`docker compose` and `make up` read that file by themselves. `make dev` names
its files and does not: add `-f docker-compose.override.yml` to its command.

## The six mandatory values, in detail

Each is enforced **twice** — once by `docker-compose.yml` itself (the
`${VAR:?error message}` syntax, which blocks `docker compose up`
unconditionally, before any container starts) and again inside the
relevant service's own code at runtime (so you also notice when you
run a service outside Compose entirely).

| Variable | Read by | Enforced by (app) | Purpose |
|---|---|---|---|
| `SECRETS_KEY` | every service that stores or uses credentials | on any encrypt/decrypt call, in every mode; must decode to exactly 32 bytes | base64 key, AES-256-GCM encryption for every stored credential column (OAuth tokens, integration secrets, TikTok session cookie) — see `packages/shared/src/crypto.ts`. Back it up: without it those credentials cannot be read. |
| `SERVICE_TOKEN` | every service that has or calls an internal API | `core`, `twitch`, `tts`, `ai` and `public-api` refuse to start in production; `integrations` answers `503` | Bearer token the internal REST APIs require (except `/health`, `/ready` and webhook receivers) — see [REST API Reference](../develop/rest-api.md) |
| `CORE_WS_TOKEN` | `core`, `dashboard` | `packages/core/src/ws.ts`, in production | Token `core`'s WebSocket server requires for its `Auth` request — see [WebSocket API](../develop/websocket-api.md). The dashboard uses it for the live feed on its Overview page. |
| `OVERLAYS_TOKEN` | `overlays`, `dashboard` | `packages/overlays/src/http.ts`, in production | Shared secret required as a `token` query param on overlay WS connections and as a Bearer token / `token` query param on mutating overlay REST endpoints. The dashboard adds it to the browser-source URLs it shows. See [Overlays](../features/overlays.md). |
| `DASHBOARD_SESSION_SECRET` | `dashboard` | `packages/dashboard/lib/session-secret.ts`, in every mode — also enforces **32+ characters**, not just "present" | Encrypts the dashboard's session cookie (iron-session). Every restart of the dashboard signs everybody out as well. |
| `PUBLIC_API_SESSION_SECRET` | `public-api` | `packages/public-api/src/config.ts`, in production | Signs the viewer session cookie issued after Twitch OAuth login on `public-api` — kept separate from `SERVICE_TOKEN` since this service may run on a lower-trust, internet-facing host |

"In production" means `NODE_ENV=production`, the default. With
`NODE_ENV=development` those services still boot without the value; an API or
WebSocket without its token is then open to anyone who can reach it. The
**compose-level `:?` check is not gated on `NODE_ENV` at all** — it fires
regardless, since `docker-compose.yml` itself has no concept of the app's
runtime mode. In practice this means `NODE_ENV=development` doesn't
actually get you out of setting these six for Compose; it only matters if
you're running a service directly outside Compose.

## Everything else — optional, fill in later as needed

### Database / Redis

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | derived from `POSTGRES_*` below | Postgres connection string, read by every service except `public-api`. `.env.example` sets it too: change it there together with `POSTGRES_*`, or remove the line. |
| `CROFT_VERSION` | newest release | Which [release](https://github.com/Crash-Testers-Anonymous/Croft/releases) `make up` runs, for example `v0.14.0` |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `streamtool` / `streamtool` / `streamtool` | For the in-compose Postgres container, which only uses them when it creates an empty database — change the password before exposing this anywhere beyond local dev, but the default works out of the box |
| `REDIS_URL` | `redis://redis:6379` | Event bus + cooldown/rate-limit state, read by every service except `dashboard` (which only shows it) and `public-api` |
| `REDIS_MAXMEMORY` | `256mb` | Memory cap of the in-compose Redis. When it is full, Redis refuses new writes instead of dropping data. |
| `DB_POOL_MAX` | `5` | Postgres connections per service. Ten services share the server's limit (100 by default). |
| `DB_STATEMENT_TIMEOUT_MS` / `DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS` / `DB_CONNECT_TIMEOUT_MS` | `30000` / `30000` / `10000` | When a query, an abandoned transaction or a wait for a connection is given up |
| `DB_SCHEMA_WAIT_TIMEOUT_MS` † | `240000` | How long a service waits at start for `core` to finish the database migrations before it exits |

### Dashboard auth extras

(`DASHBOARD_SESSION_SECRET` itself is mandatory — covered above.)

| Variable | Default | Notes |
|---|---|---|
| `DASHBOARD_PUBLIC_URL` | unset | Public origin the dashboard is served from — used to build the OAuth redirect URIs shown on the Platforms page. Fine to leave blank for local dev; fill in before registering your Twitch/Google OAuth apps (see [Connecting Twitch](../connect/twitch.md)/[Connecting YouTube](../connect/youtube.md)) since the redirect URI must match exactly. |
| `UPDATE_CHECK` | `true` | The dashboard's menu shows the version, and the owner also sees when a newer release is out. For that the dashboard asks GitHub for the latest release a few times a day. `false` switches it off |
| `DASHBOARD_TRUST_PROXY` | `false` | Set `true` **only** when a reverse proxy you control always overwrites `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` (your own nginx/Caddy in front of Compose) — otherwise client-supplied headers are ignored, not trusted |
| `DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS` / `_MAX` / `_MAX_PER_USER` | `600000` / `10` / `20` | Local-login brute-force throttle tuning — per-username bucket is always active, per-IP only meaningful with `DASHBOARD_TRUST_PROXY=true` |
| `REALM_URL` / `CLIENT_ID` / `CLIENT_SECRET` | unset | Optional generic OIDC SSO (any standards-compliant provider — Keycloak, Authentik, Auth0, Okta, Zitadel, etc.), additive to local + platform OAuth login — leave all three blank to disable entirely. Login page shows as "Single Sign-On." |
| `LOCAL_LOGIN_ENABLED` | `true` | `false` makes the install SSO-only: no password form, no first-owner form (the first SSO login becomes owner), no new local accounts. Set it before you expose a fresh install to the internet. |
| `OVERLAYS_PUBLIC_URL` | unset | Only for overlays on an address of their own. Blank: the links the dashboard shows use `DASHBOARD_PUBLIC_URL`, or `http://localhost:3000` without it, and the dashboard passes them on |
| `PUBLIC_API_URL` | unset; Compose: `http://public-api:4008` | Where the dashboard passes the viewers' pages on to (`/leaderboard`, `/store`, `/guest`, ...). Blank: it does not answer for them |

The dashboard finds the other services through `OVERLAYS_URL`, `TTS_URL`,
`TIKTOK_URL`, `INTEGRATIONS_URL`, `AI_URL` and `CORE_URL`. Compose sets them
to the bundled services; `.env` cannot change them.

### AI persona service — fully optional

Leave every one of these unset and `ai` still starts fine (persona CRUD
works), it just skips chat/commentary/moderation-assist, captions and
translation until you point it at a model. Come back to this whenever you're ready — see
[AI Personas](../features/ai-personas.md).

| Variable | Default | Notes |
|---|---|---|
| `AI_PROVIDER` | `ollama` | `ollama` (native `/api/chat`) or `openai` (OpenAI-compatible `/v1/chat/completions` — covers Ollama's own `/v1` route, LM Studio, vLLM, llama.cpp server, text-generation-webui, OpenRouter, or OpenAI itself) |
| `AI_BASE_URL` | unset | Point at whatever Ollama/OpenAI-compatible endpoint you already run |
| `AI_API_KEY` | unset | Only needed for `AI_PROVIDER=openai` endpoints that require auth |
| `OLLAMA_URL` | unset | Older name of `AI_BASE_URL`; ignored if `AI_BASE_URL` is set |
| `AI_CHAT_TIMEOUT_MS` | `60000` | Raise for slower local models |
| `AI_MAX_PROMPT_CHARS` | `8000` | Lower to control cost against a paid endpoint |
| `AI_PERSONA_CONCURRENCY` † | `3` | Personas that may ask the model at the same time for one event |

**Live captions and translation** (also the `ai` service):

| Variable | Default | Notes |
|---|---|---|
| `STT_URL` | unset | Speech-to-text server with the OpenAI transcription API. Needed for captions: audio is never sent to `AI_BASE_URL` unless you name it here. |
| `STT_API_KEY` | unset | Its key, if it needs one |
| `STT_MODEL` | `localai/whisper-1` | Its model |
| `STT_TIMEOUT_MS` † | `30000` | How long to wait for one transcription |
| `TRANSLATE_MODEL` | `localai/qwen4:35b-a3b` | Default translation model, on the `AI_BASE_URL` endpoint |
| `TRANSLATE_MODELS` | unset | Other models the Captions page may offer, comma-separated |

**Feature flags** (Flipt, read by `ai` only). Without `FLIPT_URL` every flag
keeps its default behaviour.

| Variable | Default | Notes |
|---|---|---|
| `FLIPT_URL` | unset | Flipt server |
| `FLIPT_ENVIRONMENT` / `FLIPT_NAMESPACE` | `production` / `croft` | Which flags to read |
| `FLIPT_CLIENT_TOKEN` | unset | Evaluate-only client token |
| `FLIPT_UPDATE_INTERVAL` | `30` | Seconds between refreshes |

### Core

| Variable | Default | Notes |
|---|---|---|
| `CORE_RATE_LIMIT_WINDOW_MS` / `CORE_RATE_LIMIT_MAX` | `60000` / `600` | Requests per client address and window on `core`'s REST API |
| `CORE_WRITE_BATCH_INTERVAL_MS` / `CORE_WRITE_BATCH_MAX_SIZE` | `500` / `200` | How often, or after how many rows, chat and event log rows are written |
| `CORE_ACTION_MAX_AGE_MS` | `60000` | How old an event may be when its action is tried again after a failure |
| `CORE_SUPPORT_MAX_AGE_MS` | `600000` | The same for subs, bits, tips, gifts, redemptions and raids. Also read by `overlays`, for raid shoutouts. |
| `SONG_REQUEST_COST` † / `SONG_REQUEST_COOLDOWN_MS` † | `0` / `0` | Points a song request costs, and the wait per viewer between two |
| `CORE_MAX_CONCURRENT_EVENTS` † | `32` | Events handled at the same time |
| `CORE_WS_MAX_CLIENTS` † | `200` | Connections on `core`'s WebSocket server |
| `CORE_RETENTION_PRUNE_INTERVAL_MS` † | `86400000` (1 day) | How often old log rows are deleted (how long they are kept is on the Settings page) |

### YouTube and TikTok

| Variable | Default | Notes |
|---|---|---|
| `YOUTUBE_POLL_INTERVAL_MS` / `YOUTUBE_POLL_INTERVAL_MAX_MS` | `5000` / `60000` | Shortest and longest pause between two chat polls. Raise them when you run into the API quota, see [Connecting YouTube](../connect/youtube.md). |
| `YOUTUBE_COMMAND_PREFIX` † | `!` | What a chat command starts with on YouTube |
| `YOUTUBE_CHAT_SEND_MIN_INTERVAL_MS` † / `YOUTUBE_CHAT_SEND_BUCKET_CAPACITY` † | `2500` / `2` | Limit on chat messages Croft sends |
| `TIKTOK_CONFIG_POLL_MS` † | `30000` | How often a changed @username is looked for |

### Overlays

| Variable | Default | Notes |
|---|---|---|
| `TWITCH_URL` | `http://twitch:4001` | Where `overlays` (clips, avatars) and `core` (raid out, panic button, temporary VIP, ads) reach `twitch`'s REST API. The Compose default is already correct for the bundled stack; only change it for a non-default Kubernetes/Helm service name. |
| `TTS_URL` | `http://tts:4005` | Where `overlays` gets the audio for the `tts-player` overlay |
| `OVERLAYS_SHOUTOUT_MAX_AGE_MS` † | `60000` | How old an event may be when its shoutout is tried again |
| `PRONOUNS_API_URL` † | `https://pronouns.alejo.io/api` | Where the chat overlays look up pronouns, when switched on |

### Folders

All †. The defaults are where the images and the Compose volumes expect them;
only change them when you run a service without the images.

| Variable | Service | Default |
|---|---|---|
| `PLUGINS_DIR` | `core` | `plugins` in the working directory (`/repo/plugins`) |
| `USER_INTEGRATIONS_DIR` | `integrations` | `user-integrations` in the working directory |
| `USER_OVERLAYS_DIR` | `overlays` | `packages/overlays/user` |
| `CLIPS_DIR` | `overlays` | `/repo/packages/overlays/clips` (uploaded clips, volume `clips-data`) |
| `SFX_DIR` | `tts` | `/repo/packages/tts/sfx` (volume `sfx-data`) |
| `AUDIO_CACHE_DIR` | `tts` | `/repo/packages/tts/audio` |
| `PIPER_BIN` / `PIPER_MODEL` / `PIPER_VOICES_DIR` | `tts` | `piper` / `/opt/piper/voices/en_US-lessac-medium.onnx` / `/opt/piper/voices` |
| `YTDLP_BIN` | `tts` | `yt-dlp` |

### Other sites

All †, only useful for a mirror or a test server: `SEVENTV_API_URL`,
`BTTV_API_URL`, `BTTV_CDN_URL`, `TWITCH_ID_URL`, `TWITCH_API_URL` (`core`),
`POKEAPI_URL` (`core`, `overlays`), `POKEMON_SPRITE_BASE_URL` (`overlays`,
and `core` for the catching game), `SPOTIFY_API_URL` (`overlays`),
`SPOTIFY_ACCOUNTS_URL` (`overlays`, `dashboard`).

### Event stream tuning

All †, and the defaults are fine for nearly everyone. `core`, `overlays`, `ai`
and `tts` read events with the same settings, each under its own prefix:
`CORE_EVENTS_`, `OVERLAYS_EVENTS_`, `AI_EVENTS_`, `TTS_CHAT_EVENTS_`.

| Ending | Default | Meaning |
|---|---|---|
| `BLOCK_MS` | `5000` | How long one read waits for new events |
| `READ_COUNT` | `32` | Events per read |
| `CLAIM_IDLE_MS` | `30000` | After this long without an answer an event is tried again |
| `CLAIM_INTERVAL_MS` | `10000` | How often that is checked |
| `CLAIM_BATCH` | `50` | Events per check |
| `MAX_DELIVERIES` | `5` | Tries before an event goes to the dead-letter stream |
| `CONSUMER_GROUP` | `core-consumers`, `overlays-consumers`, `ai-consumers`, `tts-chat-consumers` | Name of the consumer group |

Also: `CORE_EVENTS_MAX_IN_FLIGHT` (four times the read count),
`OVERLAYS_SUPPORT_CONSUMER_GROUP` (`overlays-support`),
`INTEGRATIONS_EVENTS_CONSUMER_GROUP` (`integrations-consumers`),
`AI_REPLY_MAX_AGE_MS` (`60000`, how old an event may be when an AI reply is
tried again), `CORE_EVENT_STREAM_METRICS_INTERVAL_MS` (`30000`), and
`CORE_CONSUMER_NAME`, `OVERLAYS_CONSUMER_NAME`, `AI_CONSUMER_NAME`,
`INTEGRATIONS_CONSUMER_NAME` (the container's hostname). See
`docs/develop/redis-streams.md`.

### `public-api` — only matters if you're using it

(`PUBLIC_API_SESSION_SECRET` itself is mandatory for `docker compose up` to
succeed at all — covered above — but functionally, none of this matters
unless you actually want viewer-facing features.)

| Variable | Default | Notes |
|---|---|---|
| `TWITCH_VIEWER_CLIENT_ID` / `TWITCH_VIEWER_CLIENT_SECRET` / `TWITCH_VIEWER_REDIRECT_URI` | unset | A **separate** Twitch Developer app from the streamer's broadcaster app (identity-only scope, no channel permissions) — only needed for viewer login. Leave blank and `public-api` still runs, viewer OAuth login just won't work yet. All three are required together — missing any one and `/auth/twitch/login`/`/callback` return `503`. |
| `TWITCH_EXTENSION_SECRET` | unset | Only relevant once a Twitch Extension exists on top of this API (JWT-signed requests from inside the Extension iframe) |
| `PUBLIC_API_ORIGINS` | unset (no cross-origin credentialed requests allowed) | Comma-separated allowlist of origins allowed to make credentialed (`fetch(..., {credentials:'include'})`) cross-origin requests — required if you're building a separate site (a different origin than the dashboard) against `public-api`, e.g. [Example: Public API Website](../develop/examples/viewer-website.md) |
| `PUBLIC_API_ALLOW_EXTENSION_FRAMING` † | `true` | Whether `public-api` sends the headers that allow it to be iframed by a Twitch Extension |
| `PUBLIC_API_CACHE_TTL_MS` † | `20000` | In-memory GET cache TTL for `/leaderboard`, `/store`, `/songqueue`, `/commands` — never applies to `/me*` |
| `PUBLIC_API_RATE_LIMIT_WINDOW_MS` † / `PUBLIC_API_RATE_LIMIT_MAX` † | `60000` / `60` | Per-IP fixed-window rate limit applied to every `public-api` route — this is the one service directly reachable by an anonymous internet client |
| `PUBLIC_API_SESSION_TTL_SECONDS` † | `604800` (7 days) | Viewer session cookie lifetime |
| `TRUST_PROXY` † | unset | Set to the string `'true'` to make `public-api` trust `X-Forwarded-For` — only if a reverse proxy you control always overwrites it, same caveat as `DASHBOARD_TRUST_PROXY` above. Without it, every visitor behind your proxy shares one rate limit. |
| `CORE_URL` | `http://core:4000` | Where `public-api` reaches `core`'s REST API — the Compose default is already correct for the bundled stack; only change it if you're running `public-api` against a separate `core` deployment |

### Observability

See [Architecture § Observability](../develop/architecture.md#observability) for the
bigger picture and `docs/operate/observability.md` in the repo for the full
reference (correlating signals during a real incident, a local dev
quick-start against a Grafana LGTM stack, etc.). Structured JSON logging
itself is **always on** (no flag) — everything below is either the one
knob that tunes it, or additional opt-in signals layered on top.

| Variable | Default | Notes |
|---|---|---|
| `LOG_LEVEL` | `info` (outside Compose: `debug` with `NODE_ENV=development`) | One of `debug`/`info`/`warn`/`error`, case-insensitive — see `packages/shared/src/logger.ts`. Dial down to `warn` on a busy install if log volume becomes a concern. |

**OpenTelemetry — traces, metrics, and logs.** Strictly
opt-in, the SDK is not even loaded when disabled — see
`packages/shared/src/otel.ts`. Read by every backend service, not by the
dashboard. Every structured log line also ships via OTel's Logs API
once enabled, correlated with `trace_id`/`span_id` so a log line and the
trace it happened inside are one click apart in Grafana/Loki.

| Variable | Default | Notes |
|---|---|---|
| `OTEL_ENABLED` | `false` | This repo's own switch — everything else in this block is standard OTel SDK-autoconfiguration, not invented here |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://alloy:4318` | Base OTLP endpoint (traces+metrics+logs). The default is the bundled `alloy` collector, which forwards to the addresses in `docker/alloy/config.alloy`: **change those to your own first**. Or set this to an OTel Collector of yours. |
| `ALLOY_TEMPO_URL` / `ALLOY_MIMIR_URL` / `ALLOY_LOKI_URL` | unset | Where the `alloy` container sends traces, metrics and logs. Unset = that signal goes nowhere |
| `ALLOY_BASIC_AUTH_USER` / `ALLOY_BASIC_AUTH_PASSWORD` | `alloy` / unset | What the `alloy` container signs in with at those addresses |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` | `grpc` \| `http/protobuf` \| `http/json`, for traces and metrics; logs always go as `http/json` |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Comma-separated `key=value` request headers on every export — where Basic Auth for a collector behind an auth proxy goes, e.g. `Authorization=Basic <base64 user:pass>` |
| `OTEL_RESOURCE_ATTRIBUTES` | `deployment.environment=development` | Extra resource attributes attached to every span and metric |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | `parentbased_traceidratio` / `1.0` | Trace sampling — `1.0` (100%) is fine for a single-streamer install, lower it on a busier one |
| `NODE_OPTIONS` | `--import=/repo/packages/shared/dist/otel-preload.js` | Preloads OTel's ESM instrumentation hook — needed for full http/express/pg/ioredis auto-instrumentation in this full-ESM codebase. Harmless when `OTEL_ENABLED=false`. |
| `OTEL_SERVICE_NAME` | the service's name | Set by Compose for each service; `.env` cannot change it |

**Pyroscope — continuous CPU/memory profiling.** Opt-in
via its own separate switch (`packages/shared/src/pyroscope.ts`) since
profiling has real sampling overhead an operator might not want even with
traces/metrics/logs on:

| Variable | Default | Notes |
|---|---|---|
| `PYROSCOPE_ENABLED` | `false` | Wired into every backend service's `index.ts` |
| `PYROSCOPE_SERVER_ADDRESS` | unset | e.g. `https://pyroscope.<your-domain>` |
| `PYROSCOPE_BASIC_AUTH_USER` / `PYROSCOPE_BASIC_AUTH_PASSWORD` | the `ALLOY_BASIC_AUTH_*` values | Only if your Pyroscope endpoint sits behind Basic Auth |

**Grafana Faro — RUM, dashboard frontend only.** Opt-in.
The client-side vars are build-time (baked into the Next.js bundle at
`next build`, see `packages/dashboard/Dockerfile`'s `ARG` block) — setting
them in `environment:` alone is too late, they must be present at build
time (`docker-compose.yml` passes them as `build.args` for this reason).
The Faro Web SDK never talks to the collector directly: it posts to the
dashboard's own `/api/faro-collect` route
(`packages/dashboard/app/api/faro-collect/route.ts`), which attaches Basic
Auth server-side — so collector credentials never reach the browser.

| Variable | Default | Notes |
|---|---|---|
| `NEXT_PUBLIC_FARO_ENABLED` | `false` | Build-time, client-side |
| `NEXT_PUBLIC_FARO_APP_NAME` | `croft-dashboard` | Build-time, client-side |
| `NEXT_PUBLIC_FARO_APP_VERSION` | `dev` | Build-time, client-side |
| `NEXT_PUBLIC_FARO_ENVIRONMENT` | `development` | Build-time, client-side |
| `FARO_COLLECTOR_URL` | unset | Server-side only — `/api/faro-collect` proxy target. Blank makes the proxy a no-op even if `NEXT_PUBLIC_FARO_ENABLED=true`. |
| `FARO_BASIC_AUTH_USER` / `FARO_BASIC_AUTH_PASSWORD` | unset | Server-side only, never sent to the browser |

**Error reporting (Sentry protocol).** Read by `core`, `twitch`, `youtube` and
`dashboard`; see `docs/operate/observability.md`.

| Variable | Default | Notes |
|---|---|---|
| `SENTRY_DSN` † | unset | Where errors are reported, for example a GlitchTip project. Unset means nothing is sent. |
| `SENTRY_ENVIRONMENT` † / `SENTRY_RELEASE` † | unset | Labels on each report |

**Engagement metrics** (`packages/shared/src/metrics.ts`) have no env vars
of their own — `streamtool_loyalty_points_delta_total`,
`streamtool_redemptions_total`, `streamtool_song_requests_total`,
`streamtool_raffle_entries_total`, `streamtool_raffle_winners_total`,
`streamtool_poll_votes_total`, `streamtool_automod_actions_total`, and
`streamtool_clips_created_total` are just more instruments on the same
OTel meter as everything else — they start emitting the moment
`OTEL_ENABLED=true`, no separate flag.

### Ports

The ports are fixed in `docker-compose.yml`: `core` 4000, `twitch` 4001,
`youtube` 4002, `tiktok` 4003, `integrations` 4004 (and 9000/udp for OSC),
`tts` 4005, `ai` 4006, `overlays` 4007, `public-api` 4008, `kick` 4009,
`dashboard` 3000, `alloy` 12345. If a port is taken, change the left
number of that service's `ports:` entry in `docker-compose.yml`. Only
`dashboard` and `public-api` are reachable from other machines.

Outside Compose, each service listens on `PORT`, with the number above as its
default.

### Development and tests only

`BCRYPT_COST` (`12`, password hashing in the dashboard; lower only in tests),
`E2E_BASE_URL` (Playwright, see `docs/develop/ci-tests.md`) and
`TEST_DATABASE_URL` (unit tests that need a real Postgres).

## NOT set as env vars

Twitch/YouTube/Kick OAuth client id+secret, and TikTok's username/session
cookie, are **not** env vars at all — each streamer enters their own
Twitch Developer app, Google Cloud OAuth client, Kick Developer app, and
TikTok username via the Dashboard's Platforms page (see
[Connecting Twitch](../connect/twitch.md) / [Connecting YouTube](../connect/youtube.md) /
[Connecting Kick](../connect/kick.md) / [Connecting TikTok](../connect/tiktok.md)).
They're stored encrypted in `platform_accounts` (using `SECRETS_KEY`
above), not baked into the deployment or `.env` file at all. This is what
keeps every self-hosted install on its own API quota, and it means none of
the six mandatory `.env` values above have anything to do with which
platforms you connect — you can fill in all six, run `make up`, and
connect Twitch/YouTube/Kick/TikTok entirely through the dashboard
afterward.
