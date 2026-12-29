# Croft

Self-hosted stream overlay + moderation bot. Replaces Streamer.bot's role, but
self-hosted (not Windows-only, not tied to the streaming PC), and every
platform connection (Twitch, YouTube, TikTok) authenticates with **your own**
API credentials — no shared OAuth client, no shared quota.

Full project plan and phase breakdown lives in Vikunja (project "Stream
Overlay and Bot"). This README covers running it locally; see
[docs/install/setup-guide.md](docs/install/setup-guide.md) for the full setup guide — generating
secrets, connecting Twitch/YouTube/TikTok, configuring integrations, and
deploying via Docker Compose or Kubernetes/Helm.

## Documentation

Everything is in [docs/](docs/README.md), as Markdown you can read here on
GitHub. The same pages are a website with search and an API explorer: open
**Docs** in the dashboard's menu, or run `npm ci` once and then `make docs`, and
go to <http://localhost:5173>.

After a change to an HTTP route, describe it in
[docs/develop/rest-api.md](docs/develop/rest-api.md) and run `npm run docs:api`;
the tests fail until both match the code.

## License

Croft is free software under the [GNU AGPL, version 3](LICENSE). You can host it,
change it and earn money with your stream. If you share a changed version, or run
one for other people, you have to share its source under the same license.

The license covers Croft's own code. Pokémon names, pictures and balls belong to
Nintendo, Creatures and GAME FREAK; other names and logos to their owners. Croft
is not connected to or endorsed by any of them.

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

Game effects (viewers change the game while you play) span several of these: see
[docs/features/game-effects.md](docs/features/game-effects.md).

## Run it

```bash
cp .env.example .env    # then fill in the six required values, see below
make up                 # downloads and starts the newest release
```

Every step, the values you need and how to connect your accounts:
[docs/install/docker-compose.md](docs/install/docker-compose.md). On Kubernetes:
[docs/install/kubernetes.md](docs/install/kubernetes.md).

## Local development

```bash
cp .env.example .env   # fill in SECRETS_KEY at minimum: openssl rand -base64 32
make dev                # full stack with hot reload
```

## Database

`core` applies pending migrations itself on startup — no manual step needed
after `make up` on a fresh database.

```bash
make db-generate   # generate a migration from schema changes
make db-push       # push schema directly (dev convenience)
make db-migrate    # run migrations manually, if you ever need to
```

## Feature flags

The `ai` service reads feature flags from [Flipt](https://flipt.io). All settings are optional;
without `FLIPT_URL` every flag keeps its default behaviour, and Flipt is never needed to start.

| Variable | Default | |
|---|---|---|
| `FLIPT_URL` | unset | Flipt server |
| `FLIPT_ENVIRONMENT` | `production` | Flipt environment |
| `FLIPT_NAMESPACE` | `croft` | Flipt namespace |
| `FLIPT_CLIENT_TOKEN` | unset | evaluate-only client token |
| `FLIPT_UPDATE_INTERVAL` | `30` | seconds between refreshes |

In Helm, set these under `flipt:` in the chart values.

| Flag | When on |
|---|---|
| `ops-ai-moderation-pause` | Kill switch: the AI persona moderation-assist stops checking chat messages (no `moderation.flag` events). Persona chat replies and commentary carry on. |

New features go in behind a flag.

## Overlays

Skills for AI assistants, in Claude Code: `/plugin install croft --marketplace Crash-Testers-Anonymous/Croft`
([docs/features/ai-skills.md](docs/features/ai-skills.md)).

Overlay settings, uploaded files and how to add an overlay: [docs/develop/overlay-settings.md](docs/develop/overlay-settings.md).
Alerts, emote effects and the shoutout card: [docs/install/setup-guide.md](docs/install/setup-guide.md#25-alerts-emote-effects-and-shoutout-card).

## Twitch tools

Raid out, ad break warnings, a hate raid panic button and temporary VIP:
[docs/install/setup-guide.md](docs/install/setup-guide.md#24-raid-out-ad-breaks-panic-button-temporary-vip).

## Plugins

`core` and the `integrations` service each discover their own plugin type
from their own dedicated volume once, at startup — there is no
file-watch/hot-reload yet, so a plugin added or edited on disk needs a
restart of the owning service to take effect. Of the four plugin types in
`packages/shared/src/plugin.ts` (`platform`, `integration`, `action-step`,
`feature`), two are actually loaded into a running registry today:

- **`action-step`**, loaded by `core` from the `plugins/` volume (`./plugins`
  in docker-compose, the `plugins` PVC in Helm): drop a directory with a
  `manifest.json` (type `action-step`) and a compiled entry file exporting
  `{ type, schema, execute }` and it registers into the same step registry
  the Actions builder already draws from. See
  `packages/core/src/plugins/discovery.ts`.
- **`integration`**, loaded by the `integrations` service from its own
  `user-integrations/` volume (`./user-integrations` in docker-compose, the
  `user-integrations` PVC in Helm — deliberately **not** the same volume as
  `plugins/`, since these are a different enough kind of extension that
  sharing one directory would just be confusing): drop a directory with a
  `manifest.json` (type `integration`) and a compiled entry file exporting
  `{ name, create(deps), configSchema?, commandTypes?, secretFields? }` (an
  `IntegrationModule` — same shape every first-party integration under
  `packages/integrations/src/integrations/` implements) and it's merged in
  alongside the built-ins, and gets the same config-hot-reload every built-in
  integration gets. It has no card on the Dashboard's Integrations page: switch
  it on and set it up through the [REST API](docs/develop/rest-api.md). This
  is what a custom integration should be — not a fork of
  `packages/integrations/src/integrations/index.ts`, which is
  upstream-owned and would either get overwritten on the next image pull or
  turn into a permanent merge conflict on a source fork. See
  `packages/integrations/src/user-integrations.ts`.

`platform` and `feature` are still recorded in the Dashboard's Plugins page
(so you can see what's on disk) but aren't activated — there's no
connector/feature slot to load them into yet. See
`packages/shared/src/plugin.ts` for the manifest format.

Any `action-step` or `integration` plugin manifest must declare a `checksum`
field (SHA-256 of its entry file) or it is refused at load time — see
[`docs/develop/plugin-files.md`](docs/develop/plugin-files.md) for why, how to compute one, a worked
example of writing an `integration` plugin, and what this check does and
doesn't protect against.
