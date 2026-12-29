# Architecture

Every service is a dumb pipe that normalizes platform/integration events
into a shared `StreamEvent` schema and publishes it to Redis. `core` is the
only service with business logic — trigger evaluation and action execution.
Everything else either produces events (connectors, integrations) or
consumes them (tts, ai, overlays, dashboard).

## Services

```
packages/
  shared/          StreamEvent schema, EventType enum, plugin interfaces, crypto util
  db/               Drizzle ORM schema + migrations (Postgres)
  core/             Action engine, trigger evaluation, Streamer.bot v0.2 WS server, REST API
  twitch/           Twitch connector (EventSub, chat, moderation, predictions/polls/hype train)
  youtube/          YouTube connector (Live Chat API, superchats, memberships)
  tiktok/           TikTok connector (tiktok-live-connector)
  kick/             Kick connector (OAuth+PKCE, webhook events, chat send) — see Connecting Kick, ⚠️ unverified against a live account
  integrations/     StreamElements, Pulsoid, Ko-fi, Patreon, PayPal, Throne, DonorDrive, Crowd Control, OBS WS, VTube Studio, T.I.T.S., Voicemod, OSC, MIDI, Discord, Minecraft, RCON, LiveProfessor, X32, Home Assistant, Bluesky, Mastodon, generic WS/HTTP
  tts/              TTS/SFX/media playback queue
  ai/               AI personas, live captions and translation (Ollama or any OpenAI-compatible endpoint)
  overlays/         Browser-source overlay server + streamtool.js
  public-api/       Standalone viewer-facing points/leaderboard/song-request API
  dashboard/        Next.js web UI
  electron-overlay/ Optional desktop always-on-top overlay windows (not containerized)
```

Each backend service (everything except `dashboard`, `db`, `shared`,
`electron-overlay`) exposes a small HTTP API (`youtube` and `tiktok` only
`/health` and `/ready`) — see
[REST API Reference](rest-api.md) — and most publish/consume events
over Redis rather than talking to each other directly. `public-api` is the
exception: it uses neither Redis nor Postgres, only `core`'s REST API.

## The event bus

Redis ties everything together (`packages/shared/src/types.ts` for channel/
stream names, `packages/shared/src/redis-bus.ts` for the transport). The
channels are **not all the same transport**, and it matters for what you
can rely on:

| Channel/stream | Transport | Publisher(s) | Subscriber(s) |
|---|---|---|---|
| `streamtool:events:stream` | **Redis Streams + consumer groups** (`XADD`/`XREADGROUP`/`XACK`) | Every connector/integration, plus `core` and `ai` for events of their own, via `publishEvent` | `core` (`core-consumers` group), `overlays` (`overlays-consumers`, and `overlays-support` for goals and the subathon clock), `ai` (`ai-consumers`), `tts`'s chat-TTS (`tts-chat-consumers`), `integrations` (`integrations-consumers` for go-live posts and the Discord mirror, `integrations-lights` while Home Assistant is on) — each its own group, so every group gets every event independently, but within a group Redis partitions delivery across members |
| `streamtool:guest-events:stream` | Redis Streams, entries kept about 15 minutes | `twitch`, for the channels of guest streamers | `core`'s game effects only (`core-guest-consumers`) |
| `streamtool:commands` | Plain pub/sub (`PUBLISH`/`SUBSCRIBE`) | `core` (from action steps), and `ai`, `tts`, `overlays` and `integrations` for a few of their own | Connectors/integrations/`tts`/`ai`/`overlays`, filtered by `target` |
| `streamtool:tts:queue` | Plain pub/sub | `tts` | `overlays` (what the `tts-player` overlay plays) |

`core` also uses three small pub/sub channels as signals:
`streamtool:core:actions-changed` (drop cached actions),
`streamtool:core:run-reports` (a step failed in another service) and
`streamtool:game-ops:results` (a game effect has an answer).

**Events use Redis Streams, not pub/sub** (design doc:
`docs/develop/redis-streams.md`) — this is the
highest-value channel (every donation/follow/sub/cheer/chat-command/loyalty
award flows through it), so it's the one that got durability:

- `XADD ... MAXLEN ~ 50000` persists every event; a restarting consumer
  picks up where it left off instead of silently missing whatever was
  published while it was down.
- `XREADGROUP`/`XACK` give at-least-once delivery per consumer group — an
  unacknowledged entry gets reclaimed and redelivered after a handler
  crashes or a pod dies mid-processing, instead of being lost. What must
  not happen twice (an alert, an action that already began) is not run
  again: it goes to the dead-letter stream.
- A handler that keeps failing (malformed event, downstream outage) gets
  moved to a bounded dead-letter stream (`streamtool:events:dlq`, `MAXLEN ~
  10000`) after enough deliveries (5 by default), rather than head-of-line-
  blocking the rest of that group forever. `streamtool_events_dlq_depth`,
  `streamtool_events_dlq_recent`, `streamtool_events_consumer_lag{group}`, and
  `streamtool_events_consumer_pending{group}` (OTel gauges, see
  [§ Observability](#observability) below) are the operator-facing signal
  for this.
- Redis itself runs with `--appendonly yes` (AOF) specifically so a
  Redis pod restart doesn't lose recent `XADD`s that never made it into an
  RDB snapshot — see [Redis: High Availability](../operate/redis-high-availability.md)
  for what this does and doesn't cover.

**`streamtool:commands` and `streamtool:tts:queue` are plain
pub/sub, deliberately** — both want fire-and-forget broadcast-to-every-
subscriber semantics (every connector needs every command addressed to its
own `target`; the TTS queue channel is a lossy live-view, not state to
replay), which is a worse fit for a consumer group's exactly-once-per-group
partitioning. A subscriber down when one of these publishes simply
never sees that message — no retry, no DLQ, no replay. See
[Redis: High Availability](../operate/redis-high-availability.md) for what's at risk.

`core` is capped at one replica (see
[Installation: Kubernetes](../install/kubernetes.md)). The events channel is
not the reason: a consumer group can be shared by several `core` pods. But
`core` keeps its WebSocket clients, caches, write buffers and timers in its
own process, so the chart refuses more than one (`hpa.core.maxReplicas` and
`services.core.replicaCount` in `helm/streamtool/values.yaml`). The same
guard covers every other service in the chart except `dashboard`: a second
replica of a service that subscribes to `streamtool:commands` would run
every command twice.

## Observability

The signals, each with a different on/off contract — full reference in
`docs/operate/observability.md` and the env var tables in
[Environment Variables](../install/environment-variables.md):

- **Structured logging** — **always on**, no flag. Every backend service
  logs JSON lines via `@streamtool/shared`'s `createLogger(serviceName)`
  instead of raw `console.*`. `LOG_LEVEL` (`debug`/`info`/`warn`/`error`,
  defaults to `debug` in dev / `info` otherwise) is the one thing that's
  tunable — see `packages/shared/src/logger.ts`. The Compose file and
  `.env.example` set it to `info`.
- **OpenTelemetry traces + metrics + logs** — strictly opt-in via
  `OTEL_ENABLED`, a no-op when unset (the SDK, exporters and
  instrumentations are not even imported; only OpenTelemetry's small no-op
  API package is). Metrics/traces are pushed via OTLP export, not scraped from
  a `/metrics` port on any service — they only reach Prometheus/Grafana if
  your OTel Collector's receiver/remote-write is configured downstream.
  Every structured log line is also bridged into OTel's Logs API
  (`emitOtelLogRecord` in `logger.ts`) once enabled, tagged with the
  active span's `trace_id`/`span_id` so a log line and its trace are one
  click apart.
- **Continuous profiling (Pyroscope)** — strictly opt-in via
  `PYROSCOPE_ENABLED`, kept as a *separate* switch from `OTEL_ENABLED`
  since profiling has its own CPU/memory sampling overhead
  (`packages/shared/src/pyroscope.ts`). Each service profiles under its
  own app name.
- **RUM (Grafana Faro)** — dashboard frontend only, strictly opt-in via
  `NEXT_PUBLIC_FARO_ENABLED`. The Faro Web SDK posts to the dashboard's own
  `/api/faro-collect` route rather than the collector directly, so
  collector credentials never reach the browser bundle — see
  `packages/dashboard/components/faro-init.tsx` and
  `packages/dashboard/app/api/faro-collect/route.ts`.
- **Error reporting (Sentry protocol, for example GlitchTip)** — `core`,
  `twitch`, `youtube` and `dashboard` only, off unless `SENTRY_DSN` is set.
  Sends the error itself, never the request or the other log fields
  (`packages/shared/src/errreport.ts`).
- **Engagement metrics** — no separate flag, just more instruments on the
  same OTel meter as everything else in `packages/shared/src/metrics.ts`:
  `streamtool_loyalty_points_delta_total`, `streamtool_redemptions_total`,
  `streamtool_song_requests_total`, `streamtool_raffle_entries_total`,
  `streamtool_raffle_winners_total`, `streamtool_poll_votes_total`,
  `streamtool_automod_actions_total`, `streamtool_clips_created_total`.

Infra-health metrics, also on the same meter:

- `streamtool_events_dlq_depth` (gauge) — entries stuck in the events
  dead-letter stream. `streamtool_events_dlq_recent` counts only those of
  the last 10 minutes.
- `streamtool_events_consumer_lag{group}` / `streamtool_events_consumer_pending{group}`
  (gauges, one series per consumer group above) — entries not yet delivered
  / delivered-but-unacknowledged. A growing `pending` with old `idle` time
  on a group is the "that consumer fell behind or died mid-batch" signal.

The rest (event backlog, processing time, action failures, TTS queue,
connector state) is listed in `docs/operate/observability.md`.

The Dashboard's Overview page shows a **live home feed** — not polling:
a server-side bridge (`packages/dashboard/lib/core-ws-bridge.ts`) holds
one authenticated connection to `core`'s own WebSocket API (see
[WebSocket API](websocket-api.md)) and fans events out to each open browser
tab over Server-Sent Events. The browser polls every 30s only while its own
Server-Sent Events connection is down.

**Correlating signals during an actual incident**: metrics tell you *that*
and roughly *where* something's wrong; jump into Tempo for *which
request*; Loki (via each span's `trace_id`) for *why*; Pyroscope's
flamegraph for *why it's slow*, specifically; and Faro closes the loop to
the browser for dashboard-frontend issues. `docs/operate/observability.md`'s
"Debugging a real issue: correlating signals" section walks through this
end to end, including the Loki→Tempo derived-field wiring that turns a
`trace_id` in a log line into a clickable link.

The maintainer's own Grafana instance runs this against the dashboards in
the separate `grafana-dashboards` repo
(`dashboards/streaming/overview.json`, `service-health.json`,
`engagement.json`) — not part of this repo, but the natural pairing if
you're standing up the same LGTM-stack observability described above.

### `StreamEvent` — the normalized event shape

Every connector and integration converts whatever native payload it
receives into this shape before publishing:

```ts
interface StreamEvent<TData = Record<string, unknown>> {
  id: string;             // uuid
  timestamp: string;      // ISO 8601
  platform: Platform;     // 'twitch' | 'youtube' | 'tiktok' | 'discord' | 'obs' | ... | 'internal'
  type: EventType;        // 'chat.message' | 'follow' | 'subscribe' | 'cheer' | 'redeem' | ...
  source: {
    userId: string;
    username: string;
    displayName: string;
    avatarUrl?: string;
  };
  data: TData;             // event-specific payload
  channel?: StreamEventChannel; // only on events of a guest streamer's channel (game effects)
  raw?: unknown;           // untouched upstream payload — debugging only, never trust in trigger logic
}
```

`raw` is deliberately stripped before anything reaches a browser (see
`stripRaw()` in `packages/overlays/src/ws-server.ts`) — it can carry PII
from the upstream payload (e.g. a Ko-fi webhook's donor email).

Full `Platform`/`EventType` unions live in `packages/shared/src/types.ts` —
that file is the source of truth; this wiki summarizes it but the code wins
on any discrepancy.

### `OutboundCommand` — how core drives the connectors back

Action steps that need a connector to *do* something (send a chat message,
timeout a user, change an OBS scene) publish an `OutboundCommand` on
`streamtool:commands` instead of calling the connector directly:

```ts
interface OutboundCommand {
  target: string;              // 'twitch' | 'youtube' | 'kick' | 'integrations' | 'tts' | 'ai' | 'overlays'
  type: string;                // e.g. 'chat.send', 'obs.command', 'mod.timeout'
  payload: Record<string, unknown>;
}
```

Every subscriber filters by `target` and ignores commands meant for someone
else. See [Action Steps Reference](../features/action-steps.md) for which action
steps publish which command types.

## Auth model

The internal REST APIs (`core`, `twitch`, `integrations`, `tts`, `ai`)
require a `Bearer <SERVICE_TOKEN>` header on every route except `/health`,
`/ready`, `tts`'s audio files and each integration's webhook receiver
(which has its own signature/token check instead) — see
`packages/shared/src/http-auth.ts` and `packages/integrations/src/auth.ts`.
`SERVICE_TOKEN` is one shared secret across the whole internal deployment;
it's not per-service. `kick`'s only other route is Kick's signed webhook,
the write routes of `overlays` take `OVERLAYS_TOKEN` instead, and
`public-api` is for the public internet: viewers sign in with Twitch. See
[REST API Reference](rest-api.md) for details.

`core`'s WebSocket server and the `overlays` WebSocket server have their
own, separate auth — see [WebSocket API](websocket-api.md).

## Data ownership

Most business data lives in Postgres via `@streamtool/db` (Drizzle ORM) —
actions, triggers, action steps, platform accounts (encrypted OAuth
tokens), integrations config, loyalty balances, the redemption store,
personas, variables. `dashboard` reads/writes a lot of this directly rather
than through `core`'s REST API, since much of it (personas, platform
accounts, rewards store, integrations config) has no owning service.

`core` applies pending database migrations when it starts; every other
service with a database connection waits until the schema is up to date
before it serves (`packages/db/src/wait-for-schema.ts`).

Encryption: every credential column (OAuth tokens, integration secrets,
TikTok session cookie) is encrypted with AES-256-GCM using `SECRETS_KEY` —
see `packages/shared/src/crypto.ts`.
