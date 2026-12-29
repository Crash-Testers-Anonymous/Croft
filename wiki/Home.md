# streamtool wiki

Self-hosted stream overlay + moderation bot. Replaces Streamer.bot's role,
but self-hosted (not Windows-only, not tied to the streaming PC), and every
platform connection (Twitch, YouTube, Kick) authenticates with **your
own** API credentials — no shared OAuth client, no shared quota. TikTok
needs only a username.

This wiki is the full reference: setup, platform/integration configuration,
and developer documentation (event schema, WebSocket protocol, REST APIs,
plugin SDK) for anyone building against the stack.

## Getting started

- **[Architecture](Architecture)** — services, the Redis event bus, the
  `StreamEvent` schema. Read this first if you're going to build or debug
  anything.
- **[Installation: Docker Compose](Installation-Docker-Compose)** — the
  fastest way to run the full stack locally.
- **[Installation: Kubernetes](Installation-Kubernetes)** — Helm charts for
  a real deployment.
- **[Environment Variables](Environment-Variables)** — every `.env` /
  Docker Compose config value, what it does, and whether it's required.
- **[Helm Values Reference](Helm-Values-Reference)** — every `values.yaml`
  key for both Helm charts, mandatory vs. optional, and what each backs.

## Connecting platforms

- **[Connecting Twitch](Connecting-Twitch)**
- **[Connecting YouTube](Connecting-YouTube)**
- **[Connecting Kick](Connecting-Kick)** — ⚠️ unverified against a live account
- **[Connecting TikTok](Connecting-TikTok)**

## Features

- **[Integrations](Integrations)** — Discord, Bluesky, Mastodon, OBS,
  VTube Studio, T.I.T.S., Voicemod, OSC, MIDI, LiveProfessor, X32, Home
  Assistant, Minecraft and other RCON game servers, Crowd Control, Ko-fi,
  Patreon, PayPal, StreamElements, Throne, DonorDrive, Pulsoid, and generic
  WS/HTTP connectors.
- **[Actions and Triggers](Actions-and-Triggers)** — the event → condition →
  action-step pipeline that runs everything, plus timers and variables.
- **[Action Steps Reference](Action-Steps-Reference)** — every built-in
  action step and its params.
- **[Built-in Chat Commands](Built-in-Chat-Commands)** — every `!command` a
  fresh install auto-seeds (points, games, uptime, followage/accountage,
  redeem, song requests, mod alerts/permit-link), and their caveats.
- **[Auto-Moderation](Auto-Moderation)** — the rule engine, warnings, and
  AI-assisted moderation.
- **[Game Queue](Game-Queue)** — a viewer line for playing with you.
- **[Rewards and Loyalty](Rewards-and-Loyalty)** — points, the redemption
  store, song requests, channel-point integration.
- **[Overlays](Overlays)** — browser-source overlays, `streamtool.js`,
  custom user overlays.
- **[TTS and SFX](TTS-and-SFX)** — text-to-speech and sound-effect queue.
- **[AI Personas](AI-Personas)** — Ollama/OpenAI-compatible persona chat,
  commentary, moderation-assist.

These dashboard pages are described in `docs/` in the repository
(`docs/SETUP.md` unless another file is named):

- **Stream title & posts** — one title for every platform, YouTube
  scheduling, go-live posts.
- **Run History** — what each action did, with random steps and queues.
- **Alerts**, **Stream screens**, **Subathon**, **Goals**,
  **Highlight & Q&A**, **Chat Badges**, **Screen Toys**, **Captions**
  (with chat translation), **Room Lights**, **Now Playing**.
- **Pokeball**, **Catching Game**, **Drop Game**, **Stream Avatars**,
  **Points Games**, **Prize Wheel**.
- **Game Effects** — viewers pay to change the game you play, see
  `docs/GAME-EFFECTS.md`.
- **Check-in & Ranks** — check-ins, lurking, viewer ranks, walk-ons.
- **Raid Out**, **Ad Breaks**, **Panic Button**, **Temporary VIP** — Twitch
  tools.

The dashboard also has **Counters**, **Bingo**, **Raffles**, **Polls**,
**Raffle / Poll History**, **Clips (BRB)**, **Chat Log** and
**Analytics / Recap**.

## Building on top of it

- **[Plugins and SDK](Plugins-and-SDK)** — the plugin manifest format and
  the three plugin interfaces (platform connector, integration, action
  step).
- **[WebSocket API](WebSocket-API)** — core's Streamer.bot v0.2-compatible
  WS server, and the overlays WS protocol.
- **[REST API Reference](REST-API-Reference)** — every service's HTTP API,
  grouped by service, with the shared auth model.

## Worked examples

Five complete, runnable walkthroughs covering every extension point above:

- **[Example: Custom Integration](Example-Custom-Integration)** — a
  webhook-driven third-party service, wired into `integrations`.
- **[Example: Custom Plugin](Example-Custom-Plugin)** — an action-step
  plugin dropped into the `plugins/` volume, no repo code changes.
- **[Example: Custom Dashboard](Example-Custom-Dashboard)** — a standalone
  internal control panel against `core`'s REST API.
- **[Example: Custom WebSocket App](Example-Custom-WebSocket-App)** — a
  Node client for `core`'s WebSocket API (auth, subscribe, trigger
  actions).
- **[Example: Public API Website](Example-Public-API-Website)** — a
  separate public site showing chat commands and a viewer's own points via
  `public-api`.

## Operations

- **[Operational Runbooks](Operational-Runbooks)** — service restarts,
  migration failures, credential rotation, Postgres/Redis restore,
  platform reconnect failures, Helm rollback.
- **[Redis: High Availability](Redis-High-Availability)** — the
  single-instance-by-default trade-off, what you actually lose without HA,
  and when to move off it.

## Other

- **[FAQ / Troubleshooting](FAQ)**

---

Full project plan and phase breakdown lives in Vikunja (project "Stream
Overlay and Bot"). Source: [Crash-Testers-Anonymous/Croft](https://github.com/Crash-Testers-Anonymous/Croft).
