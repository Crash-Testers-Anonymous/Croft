# FAQ / Troubleshooting

## Setup

**A service refuses to start, complaining about a missing env var.**
`docker-compose.yml` needs `SECRETS_KEY`, `SERVICE_TOKEN`, `CORE_WS_TOKEN`,
`OVERLAYS_TOKEN`, `PUBLIC_API_SESSION_SECRET` and
`DASHBOARD_SESSION_SECRET`, whatever `NODE_ENV` is — Compose stops before it
starts anything if one is blank. Outside Compose, `NODE_ENV=production` makes
the services themselves refuse to start without their token (see
`packages/shared/src/http-auth.ts`); `NODE_ENV=development` only warns.

**OAuth redirect URI mismatch (Twitch or YouTube).** The URI shown on the
dashboard's Platforms page is derived from `DASHBOARD_PUBLIC_URL` (when it
is blank, from the address you opened the dashboard with) — set that
in `.env` to your real dashboard origin *before* registering the app, or
the redirect URI you register won't match what's sent. Twitch and YouTube
show two URIs each, one to connect accounts and one for the login button:
register both. Check `docker compose logs -f dashboard`.

**Everyone is signed out after a dashboard restart.** Intended: the session
key changes every time the dashboard container starts, so sign in again.

**YouTube quota errors.** Each Google Cloud project has its own daily
quota; if you're hitting limits, raise `YOUTUBE_POLL_INTERVAL_MS`, ask
Google for more quota, or move the bot account to a separate project
— see [Connecting YouTube](connect/youtube.md).

**`integrations` fails with `ERR_DLOPEN_FAILED` / `libasound.so.2`.** Only
relevant if you're running outside the provided Dockerfiles — the MIDI
library (`@julusian/midi`) ships prebuilt but needs the ALSA library
(`alsa-lib` on Alpine) at runtime; the Dockerfile already installs it.

**Services wait at startup, or the database has no tables.** `core` applies
the migrations when it starts, and every other service that uses the
database waits for that. If they keep waiting, look at `core` first
(`docker compose logs core`). `make db-migrate` runs the migrations by hand
— see [Installation: Docker Compose](install/docker-compose.md#2-run-it)
or [Installation: Kubernetes](install/kubernetes.md#3-migrations).

## Runtime

**How do I check if a service is healthy?** Every service exposes
`GET /health` (no auth required; the dashboard's is `/api/health`), and all
but the dashboard have `GET /ready`, which also checks what the service
depends on. `docker compose ps` shows the `/ready` result (the dashboard
has no healthcheck there), or curl `http://localhost:<port>/health`
directly (ports in [Environment Variables](install/environment-variables.md)).

**`core` seems to miss events.** Check that only one `core` runs. Events
arrive over a Redis Streams consumer group, so two `core` pods share them:
each event reaches one pod, and a WebSocket client only gets the events of
the pod it is connected to. Action queues and other state are also kept in
one pod's memory. The Helm chart refuses to render with more than one
`core` (`services.core.replicaCount`, `hpa.core.maxReplicas`) — see
[Architecture](develop/architecture.md) and [Installation: Kubernetes](install/kubernetes.md).

**My WebSocket client won't authenticate against `core`.** Send `Auth` as
your very first message, with the exact `CORE_WS_TOKEN` value as `token` —
see [WebSocket API](develop/websocket-api.md). Every other request is rejected until
that succeeds (unless `CORE_WS_TOKEN` is unset, which only works outside
production).

**An overlay browser source shows nothing.** Check: correct URL/name (see
[Overlays](features/overlays.md)), `?token=` appended if `OVERLAYS_TOKEN` is set,
`Origin` header not being blocked (only matters for non-OBS browser
clients — OBS's embedded browser typically sends no `Origin` and is
allowed through), and that the overlay's fixed event filter actually
includes the event type you're testing with (`custom` overlays get
everything, built-ins don't).

## Development

**I dropped a plugin `manifest.json` into `plugins/` and nothing happened.**
Discovery is wired in now (`core` scans `PLUGINS_DIR` at boot) — check, in
order: (1) is `manifest.checksum` present and correct (a missing/mismatched
checksum is refused, silently as far as the Dashboard's concerned — check
`core`'s logs for `REFUSING to load`)? (2) is `type` actually
`"action-step"` — `core` records `platform`/`integration`/`feature`
manifests into the `plugins` table but never activates them. A custom
integration belongs in `user-integrations/`, which the `integrations`
service loads. (3) did you restart `core` (or `integrations`) after
adding/editing it — there's no hot reload. See
[Plugins and SDK](develop/plugins-and-sdk.md) and
[Example: Custom Plugin](develop/examples/custom-plugin.md) for the full walkthrough.

**Where do I find every action step's exact param schema?** `GET
/action-steps` on `core` at runtime is the live source of truth — see
[REST API Reference](develop/rest-api.md). [Action Steps Reference](features/action-steps.md)
documents the built-in set for quick reference.

## Something not covered here?

Check the relevant service's own `packages/<service>/README.md` if it has
one, or the source — every non-obvious decision in this codebase tends to
have a comment explaining *why*, not just *what*.
