# streamtool

Self-hosted stream overlay + moderation bot. Replaces Streamer.bot's role, but
self-hosted (not Windows-only, not tied to the streaming PC), and every
platform connection (Twitch, YouTube, TikTok) authenticates with **your own**
API credentials — no shared OAuth client, no shared quota.

Full project plan and phase breakdown lives in Vikunja (project "Stream
Overlay and Bot"). This README covers running it locally; see
[docs/SETUP.md](docs/SETUP.md) for the full setup guide — generating
secrets, connecting Twitch/YouTube/TikTok, configuring integrations, and
deploying via Docker Compose or Kubernetes/Helm.

## Why BYO OAuth credentials matters

YouTube's Data API v3 has a shared daily quota per OAuth client. Tools that
ship one OAuth client for every user of the tool end up with all of their
users drawing against the same quota, which is why Streamer.bot's YouTube
connections are unreliable. Here, every self-hosted install uses **its own**
Google Cloud project + OAuth client and **its own** Twitch Developer
application, entered via the Dashboard's Platforms page. Nothing is baked
into this codebase.

## Architecture

Every service is a dumb pipe that normalizes platform/integration events into
a shared `StreamEvent` schema and publishes to Redis. `core` is the only
service with business logic (trigger evaluation + action execution). See
`packages/shared/src/types.ts` for the full event schema and plugin
interfaces.

```
packages/
  shared/          # StreamEvent schema, EventType enum, plugin interfaces, crypto util
  db/               # Drizzle ORM schema + migrations (Postgres)
  core/             # Action engine, trigger evaluation, Streamer.bot v0.2 WS server, REST API
  twitch/           # Twitch connector (EventSub, chat, moderation, predictions/polls/hype train)
  youtube/          # YouTube connector (Live Chat API, superchats, memberships)
  tiktok/           # TikTok connector (tiktok-live-connector)
  integrations/      # StreamElements, Pulsoid, Ko-fi, Patreon, Throne, OBS WS, VTube Studio, OSC, MIDI, Discord, generic WS/HTTP
  tts/              # TTS/SFX/media playback queue
  ai/               # Ollama persona system
  overlays/         # Browser-source overlay server + streamtool.js
  public-api/       # Standalone viewer-facing points/leaderboard/song-request API
  dashboard/        # Next.js web UI
  electron-overlay/ # Optional desktop always-on-top overlay windows (not containerized)
```

## Local development

```bash
cp .env.example .env   # fill in SECRETS_KEY at minimum: openssl rand -base64 32
make dev                # full stack with hot reload
```

## Production-shaped stack

```bash
make up
```

## Database

`core` applies pending migrations itself on startup — no manual step needed
after `make up` on a fresh database.

```bash
make db-generate   # generate a migration from schema changes
make db-push       # push schema directly (dev convenience)
make db-migrate    # run migrations manually, if you ever need to
```

## Plugins

`core` discovers plugins from the `plugins/` volume (`./plugins` in
docker-compose, the `plugins` PVC in Helm) once, at startup — there is no
file-watch/hot-reload yet, so a plugin added or edited on disk needs a core
restart to take effect. Of the four plugin types in
`packages/shared/src/plugin.ts` (`platform`, `integration`, `action-step`,
`feature`), only `action-step` is actually loaded into a running registry
today: drop a directory with a `manifest.json` (type `action-step`) and a
compiled entry file exporting `{ type, schema, execute }` and it registers
into the same step registry the Actions builder already draws from. The other
three types are recorded in the Dashboard's Plugins page (so you can see
what's on disk) but are not activated — there's no connector/integration slot
for core to load them into yet. See `packages/core/src/plugins/discovery.ts`
for exactly what happens at startup, and `packages/shared/src/plugin.ts` for
the manifest format.

Any `action-step` plugin manifest must declare a `checksum` field (SHA-256 of
its entry file) or it is refused at load time — see
[`docs/PLUGINS.md`](docs/PLUGINS.md) for why, how to compute one, and what
this check does and doesn't protect against.
