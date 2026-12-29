# Croft

Self-hosted stream overlay + moderation bot. Replaces Streamer.bot's role,
but self-hosted (not Windows-only, not tied to the streaming PC), and every
platform connection (Twitch, YouTube, Kick) authenticates with **your
own** API credentials — no shared OAuth client, no shared quota. TikTok
needs only a username.

These pages are the full reference: setup, platform/integration configuration,
and developer documentation (event schema, WebSocket protocol, REST APIs,
plugin SDK) for anyone building against the stack.

## Getting started

- **[Architecture](develop/architecture.md)** — services, the Redis event bus, the
  `StreamEvent` schema. Read this first if you're going to build or debug
  anything.
- **[Installation: Docker Compose](install/docker-compose.md)** — the
  fastest way to run the full stack locally.
- **[Installation: Kubernetes](install/kubernetes.md)** — Helm charts for
  a real deployment.
- **[Environment Variables](install/environment-variables.md)** — every `.env` /
  Docker Compose config value, what it does, and whether it's required.
- **[Helm Values Reference](install/helm-values.md)** — every `values.yaml`
  key for both Helm charts, mandatory vs. optional, and what each backs.

## Connecting platforms

- **[Connecting Twitch](connect/twitch.md)**
- **[Connecting YouTube](connect/youtube.md)**
- **[Connecting Kick](connect/kick.md)** — ⚠️ unverified against a live account
- **[Connecting TikTok](connect/tiktok.md)**

## Features

- **[Integrations](features/integrations.md)** — Discord, Bluesky, Mastodon, OBS,
  VTube Studio, T.I.T.S., Voicemod, OSC, MIDI, LiveProfessor, X32, Home
  Assistant, Minecraft and other RCON game servers, Crowd Control, Ko-fi,
  Patreon, PayPal, StreamElements, Throne, DonorDrive, Pulsoid, and generic
  WS/HTTP connectors.
- **[Actions and Triggers](features/actions-and-triggers.md)** — the event → condition →
  action-step pipeline that runs everything, plus timers and variables.
- **[Action Steps Reference](features/action-steps.md)** — every built-in
  action step and its params.
- **[Built-in Chat Commands](features/chat-commands.md)** — every `!command` a
  fresh install auto-seeds (points, games, uptime, followage/accountage,
  redeem, song requests, mod alerts/permit-link), and their caveats.
- **[Auto-Moderation](features/auto-moderation.md)** — the rule engine, warnings, and
  AI-assisted moderation.
- **[Game Queue](features/game-queue.md)** — a viewer line for playing with you.
- **[Rewards and Loyalty](features/rewards-and-loyalty.md)** — points, the redemption
  store, song requests, channel-point integration.
- **[Overlays](features/overlays.md)** — browser-source overlays, `streamtool.js`,
  custom user overlays.
- **[TTS and SFX](features/tts-and-sfx.md)** — text-to-speech and sound-effect queue.
- **[AI Personas](features/ai-personas.md)** — Ollama/OpenAI-compatible persona chat,
  commentary, moderation-assist.

These dashboard pages are described in `docs/` in the repository
(`docs/install/setup-guide.md` unless another file is named):

- **Stream title & posts** — one title for every platform, YouTube
  scheduling, go-live posts.
- **Run History** — what each action did, with random steps and queues.
- **Alerts**, **Stream screens**, **Subathon**, **Goals**,
  **Highlight & Q&A**, **Chat Badges**, **Screen Toys**, **Captions**
  (with chat translation), **Room Lights**, **Now Playing**.
- **Pokeball**, **Catching Game**, **Drop Game**, **Stream Avatars**,
  **Points Games**, **Prize Wheel**.
- **Game Effects** — viewers pay to change the game you play, see
  `docs/features/game-effects.md`.
- **Check-in & Ranks** — check-ins, lurking, viewer ranks, walk-ons.
- **Raid Out**, **Ad Breaks**, **Panic Button**, **Temporary VIP** — Twitch
  tools.

The dashboard also has **Counters**, **Bingo**, **Raffles**, **Polls**,
**Raffle / Poll History**, **Clips (BRB)**, **Chat Log** and
**Analytics / Recap**.

## Building on top of it

- **[Plugins and SDK](develop/plugins-and-sdk.md)** — the plugin manifest format and
  the three plugin interfaces (platform connector, integration, action
  step).
- **[WebSocket API](develop/websocket-api.md)** — core's Streamer.bot v0.2-compatible
  WS server, and the overlays WS protocol.
- **[API explorer](develop/api.md)** — every HTTP route with its parameters, made
  from the code; as a file for Postman and similar tools:
  [openapi.json](develop/openapi.json).
- **[REST API Reference](develop/rest-api.md)** — every service's HTTP API,
  grouped by service, with the shared auth model.

## Worked examples

Five complete, runnable walkthroughs covering every extension point above:

- **[Example: Custom Integration](develop/examples/custom-integration.md)** — a
  webhook-driven third-party service, wired into `integrations`.
- **[Example: Custom Plugin](develop/examples/custom-plugin.md)** — an action-step
  plugin dropped into the `plugins/` volume, no repo code changes.
- **[Example: Custom Dashboard](develop/examples/custom-dashboard.md)** — a standalone
  internal control panel against `core`'s REST API.
- **[Example: Custom WebSocket App](develop/examples/websocket-app.md)** — a
  Node client for `core`'s WebSocket API (auth, subscribe, trigger
  actions).
- **[Example: Public API Website](develop/examples/viewer-website.md)** — a
  separate public site showing chat commands and a viewer's own points via
  `public-api`.

## Operations

- **[Operational Runbooks](operate/runbooks.md)** — service restarts,
  migration failures, credential rotation, Postgres/Redis restore,
  platform reconnect failures, Helm rollback.
- **[Redis: High Availability](operate/redis-high-availability.md)** — the
  single-instance-by-default trade-off, what you actually lose without HA,
  and when to move off it.

## Other

- **[FAQ / Troubleshooting](faq.md)**

---

Full project plan and phase breakdown lives in Vikunja (project "Stream
Overlay and Bot"). Source: [Crash-Testers-Anonymous/Croft](https://github.com/Crash-Testers-Anonymous/Croft).
