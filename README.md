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

```bash
make db-generate   # generate a migration from schema changes
make db-push       # push schema directly (dev convenience)
make db-migrate     # run migrations (prod)
```

## Plugins

Third-party/custom plugins (platform connectors, integrations, action steps,
custom `code.execute` scripts) are discovered from the `plugins/` volume at
startup and on file-watch. See `packages/shared/src/plugin.ts` for the
manifest format.
