# Environment Variables

Full reference for `.env` (Docker Compose). For the Kubernetes/Helm
equivalent, see [Helm Values Reference](Helm-Values-Reference) — the two
are similar but not identical (Helm splits secrets differently and some
Compose-only vars don't apply). Source of truth if this drifts:
`docker-compose.yml` + `.env.example` at the repo root.

## TL;DR — what do I actually need to fill in?

**To make `make up` / `make dev` run at all, you need exactly five values.**
`docker compose` resolves variable interpolation for the *entire* file
before starting anything, so even though some of these only matter to one
specific service, all five must be set or the command fails immediately —
verified directly: `docker compose config` errors out on the first missing
one of these five, in order, before touching any other var:

```bash
openssl rand -base64 32   # -> SECRETS_KEY
openssl rand -base64 32   # -> SERVICE_TOKEN
openssl rand -base64 32   # -> CORE_WS_TOKEN
openssl rand -base64 32   # -> DASHBOARD_SESSION_SECRET
openssl rand -base64 32   # -> PUBLIC_API_SESSION_SECRET
```

Paste all five into `.env`. **Everything else in this doc is optional and
can be filled in later** — sensible defaults or a fully-working "off" state
cover the rest, including Postgres/Redis credentials, the AI provider,
OIDC SSO, the overlays token, and every viewer-facing `public-api`
value. Platform connections (Twitch/YouTube/TikTok credentials) are never
env vars at all — see [§ NOT set as env vars](#not-set-as-env-vars).

## The five mandatory values, in detail

Each is enforced **twice** — once by `docker-compose.yml` itself (the
`${VAR:?error message}` syntax, which blocks `docker compose up`
unconditionally, before any container starts) and again inside the
relevant service's own code at runtime (so the same failure happens if you
run a service outside Compose entirely, e.g. `npm run dev --workspace`).

| Variable | Enforced by (compose) | Enforced by (app) | Purpose |
|---|---|---|---|
| `SECRETS_KEY` | `docker-compose.yml` common env | every service, on any encrypt/decrypt call | 32-byte base64 key, AES-256-GCM encryption for every stored credential column (OAuth tokens, integration secrets, TikTok session cookie) — see `packages/shared/src/crypto.ts` |
| `SERVICE_TOKEN` | `docker-compose.yml` common env | `packages/shared/src/http-auth.ts`, every service, `NODE_ENV=production` | Bearer token every service's internal REST API requires (except `/health` and webhook receivers) — see [REST API Reference](REST-API-Reference) |
| `CORE_WS_TOKEN` | `core` service block | `packages/core/src/ws.ts`, `NODE_ENV=production` | Token `core`'s WebSocket server requires for its `Auth` request — see [WebSocket API](WebSocket-API) |
| `DASHBOARD_SESSION_SECRET` | `dashboard` service block | `packages/dashboard/lib/session.ts` — also enforces **32+ characters**, not just "present" | Encrypts the dashboard's session cookie (iron-session) |
| `PUBLIC_API_SESSION_SECRET` | `public-api` service block | `packages/public-api/src/identity.ts` | Signs the viewer session cookie issued after Twitch OAuth login on `public-api` — kept separate from `SERVICE_TOKEN` since this service may run on a lower-trust, internet-facing host |

`SECRETS_KEY`/`SERVICE_TOKEN`'s app-level check is additionally gated on
`NODE_ENV=production` (the default) — set `NODE_ENV=development` to defer
*that* specific enforcement layer during early local hacking (the service
still boots, with a `console.warn` instead of a hard failure). The
**compose-level `:?` check is not gated on `NODE_ENV` at all** — it fires
regardless, since `docker-compose.yml` itself has no concept of the app's
runtime mode. In practice this means `NODE_ENV=development` doesn't
actually get you out of setting these five for Compose; it only matters if
you're running a service directly (`npm run dev --workspace`) outside
Compose.

## Everything else — optional, fill in later as needed

### Database / Redis

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | derived from `POSTGRES_*` below | Postgres connection string |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `streamtool` / `streamtool` / `streamtool` | Only used by the in-compose Postgres container — change the password before exposing this anywhere beyond local dev, but the default works out of the box |
| `REDIS_URL` | `redis://redis:6379` | Event bus + cooldown/rate-limit state |

### Dashboard auth extras

(`DASHBOARD_SESSION_SECRET` itself is mandatory — covered above.)

| Variable | Default | Notes |
|---|---|---|
| `DASHBOARD_PUBLIC_URL` | unset | Public origin the dashboard is served from — used to build the OAuth redirect URIs shown on the Platforms page. Fine to leave blank for local dev; fill in before registering your Twitch/Google OAuth apps (see [Connecting Twitch](Connecting-Twitch)/[Connecting YouTube](Connecting-YouTube)) since the redirect URI must match exactly. |
| `DASHBOARD_TRUST_PROXY` | `false` | Set `true` **only** when a reverse proxy you control always overwrites `X-Forwarded-For` (your own nginx/Caddy in front of Compose) — otherwise a client-supplied header is ignored, not trusted |
| `DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS` / `_MAX` / `_MAX_PER_USER` | `600000` / `10` / `20` | Local-login brute-force throttle tuning — per-username bucket is always active, per-IP only meaningful with `DASHBOARD_TRUST_PROXY=true` |
| `REALM_URL` / `CLIENT_ID` / `CLIENT_SECRET` | unset | Optional generic OIDC SSO (any standards-compliant provider — Keycloak, Authentik, Auth0, Okta, Zitadel, etc.), additive to local + platform OAuth login — leave all three blank to disable entirely. Login page shows as "Single Sign-On." |

### AI persona service — fully optional

Leave every one of these unset and `ai` still starts fine (persona CRUD
works), it just skips chat/commentary/moderation-assist until you point it
at a model. Come back to this whenever you're ready — see
[AI Personas](AI-Personas).

| Variable | Default | Notes |
|---|---|---|
| `AI_PROVIDER` | `ollama` | `ollama` (native `/api/chat`) or `openai` (OpenAI-compatible `/v1/chat/completions` — covers Ollama's own `/v1` route, LM Studio, vLLM, llama.cpp server, text-generation-webui, OpenRouter, or OpenAI itself) |
| `AI_BASE_URL` | unset | Point at whatever Ollama/OpenAI-compatible endpoint you already run |
| `AI_API_KEY` | unset | Only needed for `AI_PROVIDER=openai` endpoints that require auth |
| `OLLAMA_URL` | unset | Back-compat alias for `AI_BASE_URL` when `AI_PROVIDER=ollama`; ignored if `AI_BASE_URL` is set |
| `AI_CHAT_TIMEOUT_MS` | `60000` | Raise for slower local models |
| `AI_MAX_PROMPT_CHARS` | `8000` | Lower to control cost against a paid endpoint |

### Overlays

| Variable | Default | Notes |
|---|---|---|
| `OVERLAYS_TOKEN` | unset — **not** compose-enforced, only recommended | Shared secret required as a `token` query param on overlay WS connections and as a Bearer token / `token` query param on mutating overlay REST endpoints. Fine to leave blank while just getting things running locally, but set it before this is reachable by anything other than you — otherwise port 4007 is an unauthenticated read of live chat/donor data. Generate with `openssl rand -hex 32`. See [Overlays](Overlays). |
| `TWITCH_URL` | `http://twitch:4001` | Where `overlays` reaches `twitch`'s REST API to fetch Twitch clips for the `clips` overlay. The Compose default is already correct for the bundled stack; only change it for a non-default Kubernetes/Helm service name. |
| `CLIPS_DIR` | `/repo/packages/overlays/clips` | Where locally-uploaded clip video files are stored — a mounted volume (`clips-data` in `docker-compose.yml`) so uploads survive container restarts, same pattern as `tts`'s `SFX_DIR`. |

### `public-api` — only matters if you're using it

(`PUBLIC_API_SESSION_SECRET` itself is mandatory for `docker compose up` to
succeed at all — covered above — but functionally, none of this matters
unless you actually want viewer-facing features.)

| Variable | Default | Notes |
|---|---|---|
| `TWITCH_VIEWER_CLIENT_ID` / `TWITCH_VIEWER_CLIENT_SECRET` / `TWITCH_VIEWER_REDIRECT_URI` | unset | A **separate** Twitch Developer app from the streamer's broadcaster app (identity-only scope, no channel permissions) — only needed for viewer login. Leave blank and `public-api` still runs, viewer OAuth login just won't work yet. All three are required together — missing any one and `/auth/twitch/login`/`/callback` return `503`. |
| `TWITCH_EXTENSION_SECRET` | unset | Only relevant once a Twitch Extension exists on top of this API (JWT-signed requests from inside the Extension iframe) |
| `PUBLIC_API_ORIGINS` | unset (no cross-origin credentialed requests allowed) | Comma-separated allowlist of origins allowed to make credentialed (`fetch(..., {credentials:'include'})`) cross-origin requests — required if you're building a separate site (a different origin than the dashboard) against `public-api`, e.g. [Example: Public API Website](Example-Public-API-Website) |
| `PUBLIC_API_ALLOW_EXTENSION_FRAMING` | `true` | Whether `public-api` sends the headers that allow it to be iframed by a Twitch Extension |
| `PUBLIC_API_CACHE_TTL_MS` | `20000` | In-memory GET cache TTL for `/leaderboard`, `/store`, `/songqueue`, `/commands` — never applies to `/me*` |
| `PUBLIC_API_RATE_LIMIT_WINDOW_MS` / `PUBLIC_API_RATE_LIMIT_MAX` | `60000` / `60` | Per-IP fixed-window rate limit applied to every `public-api` route — this is the one service directly reachable by an anonymous internet client |
| `PUBLIC_API_SESSION_TTL_SECONDS` | `604800` (7 days) | Viewer session cookie lifetime |
| `TRUST_PROXY` | unset | Set to the string `'true'` to make `public-api` trust `X-Forwarded-For` — only if a reverse proxy you control always overwrites it, same caveat as `DASHBOARD_TRUST_PROXY` above |
| `CORE_URL` | `http://core:4000` | Where `public-api` reaches `core`'s REST API — the Compose default is already correct for the bundled stack; only change it if you're running `public-api` against a separate `core` deployment |

### Observability

See [Architecture § Observability](Architecture#observability) for the
bigger picture and `docs/observability.md` in the repo for the full
reference (correlating signals during a real incident, a local dev
quick-start against a Grafana LGTM stack, etc.). Structured JSON logging
itself is **always on** (no flag) — everything below is either the one
knob that tunes it, or additional opt-in signals layered on top.

| Variable | Default | Notes |
|---|---|---|
| `LOG_LEVEL` | `debug` in dev, `info` otherwise | One of `debug`/`info`/`warn`/`error`, case-insensitive — see `packages/shared/src/logger.ts`. Dial down to `warn` on a busy install if log volume becomes a concern. |

**OpenTelemetry — traces, metrics, and (as of this pass) logs.** Strictly
opt-in, genuinely zero `@opentelemetry/*` code loaded when disabled — see
`packages/shared/src/otel.ts`. Traces/metrics have been available since an
earlier pass; every structured log line now also ships via OTel's Logs API
once enabled, correlated with `trace_id`/`span_id` so a log line and the
trace it happened inside are one click apart in Grafana/Loki.

| Variable | Default | Notes |
|---|---|---|
| `OTEL_ENABLED` | `false` | This repo's own switch — everything else in this block is standard OTel SDK-autoconfiguration, not invented here |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | Base OTLP endpoint (traces+metrics+logs) — an OTel Collector, or directly a Tempo/Mimir/Loki instance that speaks OTLP |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` | `grpc` \| `http/protobuf` \| `http/json` |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Comma-separated `key=value` request headers on every export — where Basic Auth for a collector behind an auth proxy goes, e.g. `Authorization=Basic <base64 user:pass>` |
| `OTEL_RESOURCE_ATTRIBUTES` | `deployment.environment=development` | Extra resource attributes attached to every span/metric/log |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | `parentbased_traceidratio` / `1.0` | Trace sampling — `1.0` (100%) is fine for a single-streamer install, lower it on a busier one |
| `NODE_OPTIONS` | `--import=/repo/packages/shared/dist/otel-preload.js` | Preloads OTel's ESM instrumentation hook — needed for full http/express/pg/ioredis auto-instrumentation in this full-ESM codebase. Harmless when `OTEL_ENABLED=false`. |

**Pyroscope — continuous CPU/memory profiling.** New in this pass, opt-in
via its own separate switch (`packages/shared/src/pyroscope.ts`) since
profiling has real sampling overhead an operator might not want even with
traces/metrics/logs on:

| Variable | Default | Notes |
|---|---|---|
| `PYROSCOPE_ENABLED` | `false` | Wired into every backend service's `index.ts` |
| `PYROSCOPE_SERVER_ADDRESS` | unset | e.g. `https://pyroscope.<your-domain>` |
| `PYROSCOPE_BASIC_AUTH_USER` / `PYROSCOPE_BASIC_AUTH_PASSWORD` | unset | Only if your Pyroscope endpoint sits behind Basic Auth |

**Grafana Faro — RUM, dashboard frontend only.** New in this pass, opt-in.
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
| `NEXT_PUBLIC_FARO_APP_NAME` | `streamtool-dashboard` | Build-time, client-side |
| `NEXT_PUBLIC_FARO_APP_VERSION` | `dev` | Build-time, client-side |
| `NEXT_PUBLIC_FARO_ENVIRONMENT` | `development` | Build-time, client-side |
| `FARO_COLLECTOR_URL` | unset | Server-side only — `/api/faro-collect` proxy target. Blank makes the proxy a no-op even if `NEXT_PUBLIC_FARO_ENABLED=true`. |
| `FARO_BASIC_AUTH_USER` / `FARO_BASIC_AUTH_PASSWORD` | unset | Server-side only, never sent to the browser |

**Engagement metrics** (`packages/shared/src/metrics.ts`) have no env vars
of their own — `streamtool_loyalty_points_delta_total`,
`streamtool_redemptions_total`, `streamtool_song_requests_total`,
`streamtool_raffle_entries_total`, `streamtool_raffle_winners_total`,
`streamtool_poll_votes_total`, `streamtool_automod_actions_total`, and
`streamtool_clips_created_total` are just more instruments on the same
OTel meter as everything else — they start emitting the moment
`OTEL_ENABLED=true`, no separate flag.

### Ports

All overridable, defaults shown — every one of these is fine to leave
alone unless you have a conflict:

`CORE_PORT=4000`, `TWITCH_PORT=4001`, `YOUTUBE_PORT=4002`,
`TIKTOK_PORT=4003`, `INTEGRATIONS_PORT=4004`, `TTS_PORT=4005`,
`AI_PORT=4006`, `OVERLAYS_PORT=4007`, `PUBLIC_API_PORT=4008`,
`DASHBOARD_PORT=3000`. `kick`'s port (4009) is **not** currently
overridable via a `KICK_PORT`-style env var — it's hardcoded in
`packages/kick/src/index.ts` (`process.env.PORT ?? 4009`), so only the
generic `PORT` var affects it if you're running it outside Compose.

## NOT set as env vars

Twitch/YouTube/Kick OAuth client id+secret, and TikTok's username/session
cookie, are **not** env vars at all — each streamer enters their own
Twitch Developer app, Google Cloud OAuth client, Kick Developer app, and
TikTok username via the Dashboard's Platforms page (see
[Connecting Twitch](Connecting-Twitch) / [Connecting YouTube](Connecting-YouTube) /
[Connecting Kick](Connecting-Kick) / [Connecting TikTok](Connecting-TikTok)).
They're stored encrypted in `platform_accounts` (using `SECRETS_KEY`
above), not baked into the deployment or `.env` file at all. This is what
keeps every self-hosted install on its own API quota, and it means none of
the five mandatory `.env` values above have anything to do with which
platforms you connect — you can fill in all five, run `make up`, and
connect Twitch/YouTube/Kick/TikTok entirely through the dashboard
afterward.
