# FAQ / Troubleshooting

## Setup

**A service refuses to start, complaining about a missing env var.**
`NODE_ENV=production` enforces `SECRETS_KEY`/`SERVICE_TOKEN`/
`CORE_WS_TOKEN` at boot (see `packages/shared/src/http-auth.ts`). Either set
them or switch to `NODE_ENV=development` for local work.

**OAuth redirect URI mismatch (Twitch or YouTube).** The URI shown on the
dashboard's Platforms page is derived from `DASHBOARD_PUBLIC_URL` — set that
in `.env` to your real dashboard origin *before* registering the app, or
the redirect URI you register won't match what's sent. Check
`docker compose logs -f dashboard`.

**YouTube quota errors.** Each Google Cloud project has its own daily
quota; if you're hitting limits, move the bot account to a separate project
— see [Connecting YouTube](Connecting-YouTube).

**`docker compose build` fails on `midi` / node-gyp.** Only relevant if
you're building outside the provided Dockerfiles — `packages/integrations`
needs `python3 make g++ alsa-lib-dev` present to compile the `midi` native
addon; the Dockerfile already installs these.

**Migrations never ran.** No service runs them automatically on boot — see
[Installation: Docker Compose](Installation-Docker-Compose#3-first-run-create-your-admin-login)
or [Installation: Kubernetes](Installation-Kubernetes), `make db-migrate`.

## Runtime

**How do I check if a service is healthy?** Every service exposes
`GET /health` (no auth required) — `docker compose ps` shows health status,
or curl `http://localhost:<port>/health` directly (ports in
[Environment Variables](Environment-Variables)).

**`core` seems to miss events / act twice.** `core` cannot run more than
one replica — its scheduler has no leader election, so more than one pod
means every scheduled trigger fires once per pod (see
[Architecture](Architecture) and [Installation: Kubernetes](Installation-Kubernetes)).
Event dispatch itself now runs over a Redis Streams consumer group (not
plain pub/sub), which *would* support multiple `core` pods sharing the
work — but the replica cap is still enforced (`hpa.core.maxReplicas`) as a
deliberate, not-yet-revisited safety rail. If you're running a custom
deployment that scaled `core` beyond 1 anyway, the scheduler leader-election
gap is the part still guaranteed to double-fire.

**My WebSocket client won't authenticate against `core`.** Send `Auth` as
your very first message, with the exact `CORE_WS_TOKEN` value as `token` —
see [WebSocket API](WebSocket-API). Every other request is rejected until
that succeeds (unless `CORE_WS_TOKEN` is unset, which only works outside
production).

**An overlay browser source shows nothing.** Check: correct URL/name (see
[Overlays](Overlays)), `?token=` appended if `OVERLAYS_TOKEN` is set,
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
`"action-step"` — `platform`/`integration`/`feature` manifests are recorded
into the `plugins` table but never activated, by design, today. (3) did
you restart `core` after adding/editing it — there's no hot reload. See
[Plugins and SDK](Plugins-and-SDK) and
[Example: Custom Plugin](Example-Custom-Plugin) for the full walkthrough.

**Where do I find every action step's exact param schema?** `GET
/action-steps` on `core` at runtime is the live source of truth — see
[REST API Reference](REST-API-Reference). [Action Steps Reference](Action-Steps-Reference)
documents the built-in set for quick reference.

## Something not covered here?

Check the relevant service's own `packages/<service>/README.md` if it has
one, or the source — every non-obvious decision in this codebase tends to
have a comment explaining *why*, not just *what*.
