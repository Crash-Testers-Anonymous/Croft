# Observability

This doc covers structured logging (always on, with a layered LOG_LEVEL),
OpenTelemetry traces/metrics/logs (strictly opt-in), continuous profiling via
Pyroscope (strictly opt-in), Grafana Faro RUM for the dashboard frontend
(strictly opt-in), and error reporting over the Sentry protocol (strictly
opt-in, four services). The dashboard's own server code has no OpenTelemetry
or Pyroscope.
See the root [README](../README.md) for the architecture overview and
[SETUP.md](./SETUP.md) for getting a full stack running.

## Contents

- [Structured logging](#structured-logging)
  - [LOG_LEVEL](#log_level)
- [OpenTelemetry — opt-in traces, metrics, and logs](#opentelemetry--opt-in-metrics-and-tracing)
  - [Why opt-in, why OpenTelemetry](#why-opt-in-why-opentelemetry)
  - [Enabling it](#enabling-it)
  - [Standard env vars that control it](#standard-env-vars-that-control-it)
  - [What gets emitted](#what-gets-emitted)
  - [Pointing an OTel Collector at these services](#pointing-an-otel-collector-at-these-services)
  - [Cross-service trace stitching (Redis hop)](#cross-service-trace-stitching-redis-hop)
  - [Alerting](#alerting)
- [Health checks](#health-checks)
- [Continuous profiling — Pyroscope](#continuous-profiling--pyroscope)
- [RUM — Grafana Faro (dashboard only)](#rum--grafana-faro-dashboard-only)
- [Error reporting — Sentry protocol](#error-reporting--sentry-protocol)
- [Engagement metrics](#engagement-metrics)
- [Debugging a real issue: correlating signals](#debugging-a-real-issue-correlating-signals)
- [Local dev quick-start against a Grafana LGTM stack](#local-dev-quick-start-against-a-grafana-lgtm-stack)

## Structured logging

Every backend service (`core`, `twitch`, `youtube`, `tiktok`, `kick`,
`integrations`, `tts`, `ai`, `overlays`, `public-api`) logs structured JSON lines via
`@streamtool/shared`'s `createLogger(serviceName)` instead of raw
`console.log`/`console.warn`/`console.error` string concatenation. This is
**always on** — there's no flag to disable it, unlike metrics/tracing below.

Each line is a single JSON object:

```json
{
  "timestamp": "2026-01-15T03:04:05.000Z",
  "level": "error",
  "service": "core",
  "message": "error handling inbound event",
  "eventId": "a1b2c3d4-...",
  "error": { "name": "Error", "message": "connect ECONNREFUSED", "stack": "..." }
}
```

- `debug`/`info` go to stdout, `warn`/`error` go to stderr (matching
  `console`'s own stream split, so anything already separating the two
  keeps working).
- Optional fields — `eventId`, `requestId`, `actionId`, `error`, and any
  other metadata a call site wants. Nothing is mandatory beyond `service`/`level`/`message`.
- **Redaction**: known-secret-shaped field names (`accessToken`,
  `refreshToken`, `oauthClientSecret`, `serviceToken`, `password`, etc. —
  case/punctuation-insensitive) are replaced with `"[REDACTED]"` if a caller
  ever passes them as metadata, recursively through nested objects. This is
  a pragmatic naive check, not a general PII-scanning engine — see
  `packages/shared/src/logger.ts`'s `SENSITIVE_FIELD_NAMES` for the exact list.
- Implementation: a small wrapper of our own, not `pino`. This is a
  human-event-rate system (chat messages, connector state changes, action
  runs), not a hot loop where `pino`'s worker-thread/async-transport
  performance advantage matters.
- Every log line is also bridged into OTel's Logs API (`emitOtelLogRecord` in
  `logger.ts`), which is a no-op until `OTEL_ENABLED=true` registers a real
  `LoggerProvider` (see [OpenTelemetry](#opentelemetry--opt-in-metrics-and-tracing)
  below) — when it is, every log line also ships over OTLP with `trace_id`/`span_id`
  attached automatically from the active span, so a log line and the trace it
  happened inside are one click apart in Grafana.

### LOG_LEVEL

Every service reads `LOG_LEVEL` once at startup (`debug` | `info` | `warn` |
`error`, case-insensitive) and drops anything below that threshold before
it's even formatted — see `packages/shared/src/logger.ts`'s `resolveMinLevel`.
Defaults to `debug` when `NODE_ENV=development` and unset, `info` otherwise;
`docker-compose.yml` passes `info` unless `.env` says otherwise.

No service writes `debug` lines of its own, so `debug` shows the same as
`info`. It is there for plugins and code of your own that use the logger.

| Environment | Recommended `LOG_LEVEL` |
|---|---|
| Normal running install | `info` |
| Very high-traffic install, log volume a concern | `warn` |

**Coverage**: a few warnings in `packages/shared` (an unset
`SERVICE_TOKEN`, a plugin that does not load, a command that cannot be
parsed) still use plain `console.*`, so they are not JSON and are not exported.
The dashboard's Next.js server also writes its own plain-text lines.

## OpenTelemetry — opt-in metrics and tracing

### Why opt-in, why OpenTelemetry

This project runs on other people's servers, not just the maintainer's.
Two requirements shaped this:

1. **An operator who doesn't want metrics/tracing gets genuinely zero
   telemetry code paths active** — not "the exporter can't reach anything so
   it silently no-ops," but the OpenTelemetry SDK never even being imported
   into the process. Every service checks `OTEL_ENABLED` first; when it's
   unset, the SDK, its exporters and the instrumentations are not imported,
   parsed, or executed. Only OpenTelemetry's small API packages are, and
   without an SDK those do nothing.
2. **An operator who DOES want observability can point this at whatever
   backend they run** — Grafana/Tempo/Mimir, Datadog, Honeycomb, Jaeger,
   anything that speaks OTLP. OpenTelemetry is the vendor-neutral protocol
   every serious backend ingests; baking in a Prometheus client or a
   proprietary vendor SDK would force every operator onto one specific tool.

### Enabling it

With Docker Compose, set `OTEL_ENABLED=true` in `.env`; it goes to every
service. The Helm charts have no value for it (or for any other variable on
this page), so on Kubernetes you have to add the variables to the Deployments
yourself, for example with a Helm post-renderer.

That alone gets you: the SDK's own resource detection, an OTLP exporter for
traces/metrics reading standard env vars (below), and every custom metric in
`packages/shared/src/metrics.ts` and `event-stream-metrics.ts` (see
[What gets emitted](#what-gets-emitted)).

**For full HTTP/Express/PostgreSQL/Redis auto-instrumentation**, also set
`NODE_OPTIONS` to preload `@streamtool/shared`'s ESM bootstrap. Compose
already does this for every service except the dashboard:

```
NODE_OPTIONS=--import=/repo/packages/shared/dist/otel-preload.js
```

This is necessary because this codebase is full ESM
(`"type": "module"`). Node's ESM loader resolves and evaluates an entire
static import graph before any application code in the entry module runs —
so a call to `initOtel()` inside `main()` happens *after*
express/pg/ioredis are already loaded, which is too late for
auto-instrumentation to patch them (verified empirically, not assumed — see
`otel-preload.ts`'s header comment). `--import` preloading is Node/OTel's
own documented mechanism for this
([opentelemetry-js/doc/esm-support.md](https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md)).

Without the preload, every service's `index.ts` still calls `initOtel()`
directly as a best-effort fallback — you still get custom metrics and the
SDK's own pipeline running, just not http/pg/ioredis spans.

### Standard env vars that control it

Every one of these is a standard OpenTelemetry SDK-autoconfiguration
variable — read by `@opentelemetry/sdk-node`'s `NodeSDK` itself when no
explicit exporter/reader config is passed. This codebase invents
exactly one variable, `OTEL_ENABLED` — everything else below is upstream
OTel convention, not something specific to this project:

| Variable | Purpose | Example |
|---|---|---|
| `OTEL_ENABLED` | **This repo's own switch.** Set to exactly `true` to enable OTel at all. | `true` |
| `OTEL_SERVICE_NAME` | Overrides/sets the `service.name` resource attribute. Each service also passes its own name explicitly to `initOtel()` when called from its own `index.ts`; only the `--import` preload path (which has no way to know which service it's running in) relies on this env var. Compose sets it for every service. | `core`, `tts`, `twitch`, ... |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base OTLP endpoint (traces+metrics+logs), e.g. an OTel Collector. Compose defaults it to its own `alloy` service, see [below](#pointing-an-otel-collector-at-these-services). | `http://otel-collector:4318` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `..._METRICS_ENDPOINT` / `..._LOGS_ENDPOINT` | Per-signal endpoint overrides, if the signals need to go to different places. | |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `grpc`, `http/protobuf`, or `http/json`, for traces and metrics. Logs always go as `http/json` (`otel.ts`), so with `grpc` give them an HTTP endpoint of their own. | `http/protobuf` |
| `OTEL_EXPORTER_OTLP_HEADERS` | Request headers on every export, comma-separated `key=value`, e.g. for Basic Auth. | |
| `OTEL_TRACES_EXPORTER` / `OTEL_METRICS_EXPORTER` | `otlp` (default), `console`, `none`. | `otlp` |
| `OTEL_RESOURCE_ATTRIBUTES` | Extra resource attributes on traces and metrics (not on log lines), comma-separated `key=value` pairs. `deployment.environment` also becomes Pyroscope's `environment` tag. | `deployment.environment=production` |
| `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` | Sampling strategy, e.g. to reduce trace volume on a busy install. | `parentbased_traceidratio` / `0.1` |
| `OTEL_LOG_LEVEL` | OTel SDK's own internal diagnostic logging (not this app's structured logs above). | `info` |

See the [OpenTelemetry SDK environment variable
spec](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/)
for the full list — this table covers the ones you're most likely to
actually set.

### What gets emitted

**Auto-instrumentation** (via `@opentelemetry/instrumentation-http`,
`-express`, `-pg`, `-ioredis` — the four picked deliberately instead of the
`auto-instrumentations-node` meta-package, which bundles ~30 instrumentations
including several this stack doesn't use, e.g. `fs`/`dns`/`net`/GraphQL):

| What | Covered by | Notes |
|---|---|---|
| HTTP request count, latency, error rate | `instrumentation-http` + `-express` | `instrumentation-http` emits `http.server.request.duration` as a real histogram (not just spans) with status code as an attribute — request count/latency/error-rate are all derivable from it directly in your backend (e.g. a Prometheus/Grafana histogram query), no extra wiring needed. |
| PostgreSQL pool usage and wait time | `instrumentation-pg` | Gives per-query spans, a `db.client.operation.duration` histogram and a `pg-pool.connect` span measuring time spent waiting to acquire a pooled connection. The pool itself shows as `db.client.connection.count` (by state), `db.client.connection.pending_requests` and `db.client.connection.max`. |
| Redis subscriber status and reconnects | `instrumentation-ioredis` | Per-command spans. Connection-level lifecycle (subscribe success/failure, reconnect events) isn't something this instrumentation surfaces either — see `setConnectorState` below for how connector-level connectivity is covered instead, though that's platform-connector state, not Redis-client state specifically. |

**Custom instruments** (`packages/shared/src/metrics.ts` and
`event-stream-metrics.ts`) — domain-specific metrics with no generic
auto-instrumentation equivalent, wired into the relevant service code:

| Metric | Type | Wired into |
|---|---|---|
| `streamtool_core_event_backlog` | Observable gauge | `packages/core/src/inbound.ts` — `ConcurrencyLimiter.pending` |
| `streamtool_core_event_processing_duration_ms` | Histogram, labeled `platform`/`event_type` | `packages/core/src/inbound.ts` — loading the triggers and `handleInboundEvent` |
| `streamtool_core_action_failures_total` | Counter, labeled `step_type` | `packages/core/src/executor.ts` — the per-step failure path |
| `streamtool_events_dlq_depth` | Observable gauge | `packages/core/src/index.ts` — entries in the dead-letter stream, read every 30 seconds |
| `streamtool_events_dlq_recent` | Observable gauge | same — entries added in the last 10 minutes (at most 1000) |
| `streamtool_events_consumer_lag` | Observable gauge, labeled `group` | same — entries not yet delivered to that consumer group |
| `streamtool_events_consumer_pending` | Observable gauge, labeled `group` | same — entries delivered but not acknowledged |
| `streamtool_tts_queue_depth` | Observable gauge | `packages/tts/src/index.ts` — `PlaybackQueue`'s `onUpdate` callback |
| `streamtool_tts_playback_failures_total` | Counter, labeled `item_type` | `packages/tts/src/index.ts` — `PlaybackQueue`'s `onError` callback |
| `streamtool_connector_state` | Observable gauge, labeled `platform`/`state` (1 = current, 0 = not) | `twitch`/`youtube`/`kick`/`tiktok` connectors, when they connect or disconnect. For `tiktok` it means the service watches the configured account, not that a live connection is open. |

Every one of these is safe to call unconditionally, with no
`if (OTEL_ENABLED)` check at the call site — `@opentelemetry/api`'s
meter/tracer are themselves no-op until an SDK registers a real provider.
`initOtel()` is the only thing that ever registers a real
provider, and it only runs when `OTEL_ENABLED=true`.

### Pointing an OTel Collector at these services

Docker Compose has a Grafana Alloy collector of its own, the `alloy` service,
and every service sends to it by default. Where it forwards to is written in
`docker/alloy/config.alloy`: **change the three endpoints there to your own
Tempo, Mimir and Loki** before you turn `OTEL_ENABLED` on. It signs in to them
with `ALLOY_BASIC_AUTH_USER`/`ALLOY_BASIC_AUTH_PASSWORD`, and its own page is
at `http://localhost:12345`. To leave it out, set
`OTEL_EXPORTER_OTLP_ENDPOINT`.

Any OTel Collector configured to receive OTLP will work — Grafana Alloy,
the vanilla `otel/opentelemetry-collector-contrib` image, a vendor's
managed collector, etc. Minimal example (Grafana Alloy/Collector-shaped,
exporting to Tempo for traces, a Prometheus remote-write endpoint for
metrics and Loki for logs — swap the exporters for whatever your backend expects):

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

exporters:
  otlp/tempo:
    endpoint: tempo:4317
    tls:
      insecure: true
  prometheusremotewrite:
    endpoint: http://prometheus:9090/api/v1/write
  otlphttp/loki:
    endpoint: http://loki:3100/otlp

service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [otlp/tempo]
    metrics:
      receivers: [otlp]
      exporters: [prometheusremotewrite]
    logs:
      receivers: [otlp]
      exporters: [otlphttp/loki]
```

Then, on each service:

```
OTEL_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

### Cross-service trace stitching (Redis hop)

Auto-instrumentation gives you good **per-service** traces — an HTTP
request into `core`, a Postgres query it makes, a Redis command it issues,
all show up as spans in one trace for that request. Events carry the trace
across the Redis hop too, so a donation's journey through `integrations` →
`core` is one trace: `publishEvent` injects the active span's W3C `traceparent` into the stream entry as an
extra field alongside `data`, and `consumeEventsGroup` extracts it back into
a real `Context` before invoking `onEvent`, so whatever spans that handler
creates (or that auto-instrumentation captures inside it) parent onto the
producer's trace instead of starting a new disconnected one. See
`redis-bus.ts`'s `publishEvent`/`dispatch` for the implementation.

This uses `@opentelemetry/api`'s propagation/context primitives directly
(not a dynamic import), matching how `metrics.ts` already does — both are
no-op by construction when `OTEL_ENABLED` is unset (see this doc's "Why
opt-in" section above), so there's no cost on an install
that hasn't turned tracing on. Commands (`OutboundCommand`, sent over plain
pub/sub via `publishCommand`) are **not** covered — every command subscriber
intentionally wants every command addressed to its own `target`, which is a
genuinely different (broadcast, not point-to-point) semantics from the
events stream. So what `tts` or a connector does for a command is a trace of
its own.

### Alerting

Ready-to-use Prometheus alerting rules for new dead-letter entries, consumer
lag, consumer pending and core's event backlog live in
[`alerts.prometheus.yml`](./alerts.prometheus.yml) — add its path to your
Prometheus `rule_files:`, or if you're on Kubernetes with Prometheus
Operator, set `prometheusRule.enabled: true` in this chart's `values.yaml`
instead (`helm/streamtool/templates/prometheusrule.yaml` renders the
same alerts as a `PrometheusRule` CRD). See that file's own header
comment for what it does and doesn't cover — notably, readiness-failure
alerting isn't included by default since it depends on infrastructure
(kube-state-metrics, or an external healthcheck watcher for docker-compose
installs) this repo doesn't provide.

## Health checks

Every backend service has `/health` (liveness: the process is up) and
`/ready` (readiness: 503 when something it needs cannot be reached — Postgres
and Redis for most, Postgres only for `twitch`, `core` for `public-api`).
Neither needs a token. The dashboard has only `/api/health`. See
`packages/shared/src/readiness.ts`.

## Continuous profiling — Pyroscope

Strictly opt-in via `PYROSCOPE_ENABLED=true`, same "genuinely not loaded when
disabled" contract as `OTEL_ENABLED` — see `packages/shared/src/pyroscope.ts`.
Kept as a **separate** switch from `OTEL_ENABLED` on purpose: continuous
profiling has its own real CPU/memory sampling overhead an operator might not
want even if they're fine with traces/metrics/logs.

```
PYROSCOPE_ENABLED=true
PYROSCOPE_SERVER_ADDRESS=https://pyroscope.<your-domain>
PYROSCOPE_BASIC_AUTH_USER=<user>
PYROSCOPE_BASIC_AUTH_PASSWORD=<password>
```

Each service profiles under its own app name (`core`, `twitch`, `tts`, ...).
In Compose the two Basic Auth variables default to
`ALLOY_BASIC_AUTH_USER`/`ALLOY_BASIC_AUTH_PASSWORD`.
In Grafana: **Explore → Pyroscope datasource → Application: `<service>`**.
Pairs well with a trace: a slow span in Tempo tells you *which request* was
slow; the CPU/heap flamegraph for that same window tells you *why*.

## RUM — Grafana Faro (dashboard only)

Strictly opt-in via `NEXT_PUBLIC_FARO_ENABLED=true`. Unlike every backend
signal above, the Faro Web SDK never talks to the collector directly — it
posts to the dashboard's own `/api/faro-collect` route
(`packages/dashboard/app/api/faro-collect/route.ts`), which attaches Basic
Auth server-side and forwards. This is deliberate: `NEXT_PUBLIC_*` vars are
inlined into the browser bundle and readable by anyone, so credentials in
front of the collector must never be one of them.

```
# Client-side (build-time — see packages/dashboard/Dockerfile's ARG block)
NEXT_PUBLIC_FARO_ENABLED=true
NEXT_PUBLIC_FARO_APP_NAME=streamtool-dashboard
NEXT_PUBLIC_FARO_ENVIRONMENT=development

# Server-side only — never sent to the browser
FARO_COLLECTOR_URL=https://faro.<your-domain>/collect
FARO_BASIC_AUTH_USER=<user>
FARO_BASIC_AUTH_PASSWORD=<password>
```

The four `NEXT_PUBLIC_*` values are baked in at build time, so rebuild the
dashboard image after changing them.

Faro auto-captures page loads, Web Vitals, JS errors, and network requests,
and (via `TracingInstrumentation`) traces the browser's fetch/XHR calls. The
dashboard's server has no OpenTelemetry, so such a trace ends at the browser:
it does not continue into `core` or the other services.

## Error reporting — Sentry protocol

Strictly opt-in: set `SENTRY_DSN` to report errors to GlitchTip or anything
else that speaks the Sentry protocol. `SENTRY_ENVIRONMENT` and
`SENTRY_RELEASE` are optional labels. Only `core`, `twitch`, `youtube` and
`dashboard` have it; each reports with a `component` tag.

Every `error` log line is reported, but only its error (or its message),
never its other fields. Request bodies, headers, cookies, query strings and
user data are removed and e-mail addresses are masked before anything is sent;
there is no tracing. See `packages/shared/src/errreport.ts`.

Neither `docker-compose.yml` nor the Helm charts pass these variables: add
them to those services yourself.

## Engagement metrics

On top of the infra-health metrics above (event backlog, action failures,
connector state, HTTP/DB/Redis via auto-instrumentation), `metrics.ts` also
tracks the viewer-engagement side — the numbers that make a "how's the
channel doing" dashboard fun instead of just an on-call one. Files are in
`packages/core/src` unless the table says otherwise:

| Metric | Type | Wired into |
|---|---|---|
| `streamtool_loyalty_points_delta_total` | Counter, labeled `platform`/`reason`/`direction` (earn\|spend) | `repo/loyalty.ts` and `games/common.ts` — every ledger write (adjust, transfer, redeem, song request, chat games) |
| `streamtool_redemptions_total` | Counter, labeled `item` | `repo/loyalty.ts` — `redeemStoreItem` |
| `streamtool_song_requests_total` | Counter, labeled `platform` | `repo/loyalty.ts` — `addSongRequest` |
| `streamtool_raffle_entries_total` | Counter, labeled `platform` | `repo/raffles.ts` — `addRaffleEntry` |
| `streamtool_raffle_winners_total` | Counter, labeled `raffle` | `plugins/builtin/raffles.ts` — winner draw |
| `streamtool_poll_votes_total` | Counter, labeled `platform` | `repo/raffles.ts` — `addPollVote` |
| `streamtool_automod_actions_total` | Counter, labeled `rule`/`action` (warn\|delete\|timeout) | `plugins/builtin/automod.ts` — the warnings that come before a delete or timeout are not counted |
| `streamtool_clips_created_total` | Counter, labeled `orientation` | `packages/overlays/src/clips.ts` — `createClipUpload` |

All safe to call unconditionally regardless of `OTEL_ENABLED`, same no-op
contract as every other custom instrument in `metrics.ts`.

## Debugging a real issue: correlating signals

The point of wiring all these signals isn't separate dashboards — it's
narrowing "something's wrong" down to a root cause in one flow:

1. **Metrics** show *that* something's off — `streamtool_core_action_failures_total`
   spikes, `streamtool_core_event_processing_duration_ms` p99 climbs, or an
   `http.server.request.duration` error-rate panel goes red. Metrics tell you
   *when* and roughly *where* (which service, which label).
2. **Traces** show *which request* — jump from a metric's time range into
   Tempo, filter by service, find the slow/failed span. The span tree shows
   exactly which downstream call (Postgres query, Redis command, another
   service's HTTP call) is the actual bottleneck or failure point.
3. **Logs** show *why* — every span has a `trace_id`; Loki has every log line
   emitted during that span (see `emitOtelLogRecord` above) including the
   full `error` object structured loggers attach. This is the human-readable
   "what actually happened" a span's attributes alone don't always capture.
4. **Profiles** show *why it's slow*, specifically — for a latency problem
   that isn't one bad query but genuinely expensive code, Pyroscope's
   flamegraph for that time window shows which function actually burned the
   CPU/memory.
5. **RUM** (dashboard only) closes the loop to the browser — if a viewer
   reports "the dashboard was slow/broken," Faro's session shows what they
   actually experienced; match it to the backend traces by time.

In Grafana, wire this up once: on the Loki datasource, add a **derived
field** matching `trace_id` that links to the Tempo datasource — turns every
log line with a `trace_id` into a clickable "View Trace" link. Tempo's own
"Logs for this span" (via the same derived-field convention, reversed) closes
the loop the other way.

## Local dev quick-start against a Grafana LGTM stack

Copy `.env.example` to `.env`, fill in the required secrets
(`SECRETS_KEY`/`SERVICE_TOKEN`/`CORE_WS_TOKEN`/etc. — see comments inline).
Put the addresses of your Tempo, Mimir and Loki in
`docker/alloy/config.alloy` (Compose does not pass per-signal endpoints from
`.env`), then turn every signal on:

```
OTEL_ENABLED=true
ALLOY_BASIC_AUTH_USER=<user>           # only if your stack needs auth
ALLOY_BASIC_AUTH_PASSWORD=<password>
PYROSCOPE_ENABLED=true
PYROSCOPE_SERVER_ADDRESS=https://pyroscope.<your-domain>
NEXT_PUBLIC_FARO_ENABLED=true
FARO_COLLECTOR_URL=https://faro.<your-domain>/collect
```

Then `make up` (or `make dev` for hot-reload; both rebuild the images) and generate some
traffic — chat messages, a raffle, a redemption. Everything should show up
within a minute or so (metrics are sent once a minute):

- **Traces**: Grafana → Explore → Tempo → Search → Service Name
- **Metrics**: Grafana → Explore → Mimir → `{__name__=~"streamtool_.*"}`
- **Logs**: Grafana → Explore → Loki → `{service_name=~".+"} | service="core"` (the
  service is an attribute of each line, not a Loki label)
- **Profiles**: Grafana → Explore → Pyroscope → Application
- **RUM**: open the dashboard in a browser, then Explore → Loki →
  `{job="grafana-faro"}`

Once confirmed flowing, dial `OTEL_TRACES_SAMPLER_ARG` down from `1.0` for
anything busy that is left running longer than a quick test — see
[Standard env vars](#standard-env-vars-that-control-it) above.
