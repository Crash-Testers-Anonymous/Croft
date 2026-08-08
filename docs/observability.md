# Observability

This doc covers structured logging (always on) and OpenTelemetry
metrics/tracing (strictly opt-in) for every backend service in this repo.
See the root [README](../README.md) for the architecture overview and
[SETUP.md](./SETUP.md) for getting a full stack running.

## Contents

- [Structured logging](#structured-logging)
- [OpenTelemetry — opt-in metrics and tracing](#opentelemetry--opt-in-metrics-and-tracing)
  - [Why opt-in, why OpenTelemetry](#why-opt-in-why-opentelemetry)
  - [Enabling it](#enabling-it)
  - [Standard env vars that control it](#standard-env-vars-that-control-it)
  - [What gets emitted](#what-gets-emitted)
  - [Pointing an OTel Collector at these services](#pointing-an-otel-collector-at-these-services)
  - [Cross-service trace stitching (Redis hop)](#cross-service-trace-stitching-redis-hop)
  - [Alerting](#alerting)
- [Health checks](#health-checks)

## Structured logging

Every backend service (`core`, `twitch`, `youtube`, `tiktok`, `integrations`,
`tts`, `ai`, `overlays`, `public-api`) logs structured JSON lines via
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
  other metadata a call site wants — are attached per the observability
  review's guidance. Nothing is mandatory beyond `service`/`level`/`message`.
- **Redaction**: known-secret-shaped field names (`accessToken`,
  `refreshToken`, `oauthClientSecret`, `serviceToken`, `password`, etc. —
  case/punctuation-insensitive) are replaced with `"[REDACTED]"` if a caller
  ever passes them as metadata, recursively through nested objects. This is
  a pragmatic naive check, not a general PII-scanning engine — see
  `packages/shared/src/logger.ts`'s `SENSITIVE_FIELD_NAMES` for the exact list.
- Implementation: a ~150-line dependency-free wrapper, not `pino`. This is a
  human-event-rate system (chat messages, connector state changes, action
  runs), not a hot loop where `pino`'s worker-thread/async-transport
  performance advantage matters, and it keeps `@streamtool/shared`'s runtime
  dependency footprint unchanged for logging.

**Coverage**: `packages/core/src`, `packages/twitch/src`, and
`packages/tts/src` are fully converted (the service with the most business
logic, plus the two most incident-relevant connector/pipeline services),
along with `packages/shared/src/shutdown.ts` (used by every service) and
the connector/entrypoint files in `packages/tiktok`, `packages/youtube`,
and `packages/public-api` touched while wiring up OTel (below). The
remaining `console.*` calls in `youtube`, `tiktok`, `integrations`, `ai`,
and `overlays` (mostly in files not touched by this pass) are follow-up
work — see the PR description for the exact file list.

## OpenTelemetry — opt-in metrics and tracing

### Why opt-in, why OpenTelemetry

This project runs on other people's servers, not just the maintainer's.
Two requirements shaped this:

1. **An operator who doesn't want metrics/tracing gets genuinely zero
   telemetry code paths active** — not "the exporter can't reach anything so
   it silently no-ops," but the OpenTelemetry SDK never even being imported
   into the process. Every service checks `OTEL_ENABLED` first; when it's
   unset, no `@opentelemetry/*` module is dynamically imported, parsed, or
   executed.
2. **An operator who DOES want observability can point this at whatever
   backend they run** — Grafana/Tempo/Mimir, Datadog, Honeycomb, Jaeger,
   anything that speaks OTLP. OpenTelemetry is the vendor-neutral protocol
   every serious backend ingests; baking in a Prometheus client or a
   proprietary vendor SDK would force every operator onto one specific tool.
   The maintainer's own setup is Grafana + Prometheus + Loki + Tempo at
   `example.com`, but that's one example target, not a hard dependency of this
   codebase.

### Enabling it

Set `OTEL_ENABLED=true` on a service (docker-compose.yml/Helm `environment:`
block — same place every other per-service env var already lives).

That alone gets you: the SDK's own resource detection, an OTLP exporter for
traces/metrics reading standard env vars (below), and every custom metric in
`packages/shared/src/metrics.ts` (core event backlog, event processing
duration, action failures by step type, TTS queue depth/playback failures,
connector connection state).

**For full HTTP/Express/PostgreSQL/Redis auto-instrumentation**, also set
`NODE_OPTIONS` to preload `@streamtool/shared`'s ESM bootstrap:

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
explicit exporter/reader config is passed (confirmed against its own
`create-from-env.ts`/`sdk.ts` source, not assumed). This codebase invents
exactly one variable, `OTEL_ENABLED` — everything else below is upstream
OTel convention, not something specific to this project:

| Variable | Purpose | Example |
|---|---|---|
| `OTEL_ENABLED` | **This repo's own switch.** Set to exactly `true` to enable OTel at all. | `true` |
| `OTEL_SERVICE_NAME` | Overrides/sets the `service.name` resource attribute. Each service also passes its own name explicitly to `initOtel()` when called from its own `index.ts`; only the `--import` preload path (which has no way to know which service it's running in) relies on this env var. | `core`, `tts`, `twitch`, ... |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base OTLP endpoint (traces+metrics+logs), e.g. an OTel Collector. | `http://otel-collector:4318` |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `..._METRICS_ENDPOINT` | Per-signal endpoint overrides, if traces/metrics need to go to different places. | |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `grpc`, `http/protobuf`, or `http/json`. | `http/protobuf` |
| `OTEL_TRACES_EXPORTER` / `OTEL_METRICS_EXPORTER` | `otlp` (default), `console`, `none`. | `otlp` |
| `OTEL_RESOURCE_ATTRIBUTES` | Extra resource attributes, comma-separated `key=value` pairs. | `deployment.environment=production` |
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

| Review's metric | Covered by | Notes |
|---|---|---|
| HTTP request count, latency, error rate | `instrumentation-http` + `-express` | `instrumentation-http` emits `http.server.request.duration` as a real histogram (not just spans) with status code as an attribute — request count/latency/error-rate are all derivable from it directly in your backend (e.g. a Prometheus/Grafana histogram query), no extra wiring needed. |
| PostgreSQL pool usage and wait time | `instrumentation-pg` | Gives per-query spans and a `pg-pool.connect` span measuring time spent waiting to acquire a pooled connection — useful for spotting exhaustion, but NOT a standing "N connections idle / N waiting" gauge. No maintained OTel package exposes `pg.Pool`'s live idle/waiting counts as a metric today; this is a genuine gap, not an oversight. |
| Redis subscriber status and reconnects | `instrumentation-ioredis` | Per-command spans. Connection-level lifecycle (subscribe success/failure, reconnect events) isn't something this instrumentation surfaces either — see `setConnectorState` below for how connector-level connectivity is covered instead, though that's platform-connector state, not Redis-client state specifically. |

**Custom instruments** (`packages/shared/src/metrics.ts`) — domain-specific
metrics the review calls out with no generic auto-instrumentation
equivalent, wired into the relevant service code:

| Metric | Type | Wired into |
|---|---|---|
| `streamtool_core_event_backlog` | Observable gauge | `packages/core/src/index.ts` — `ConcurrencyLimiter.pending` |
| `streamtool_core_event_processing_duration_ms` | Histogram | `packages/core/src/index.ts` — wraps `handleInboundEvent` |
| `streamtool_core_action_failures_total` | Counter, labeled `step_type` | `packages/core/src/executor.ts` — `runAction`'s per-step failure path |
| `streamtool_tts_queue_depth` | Observable gauge | `packages/tts/src/index.ts` — `PlaybackQueue`'s `onUpdate` callback |
| `streamtool_tts_playback_failures_total` | Counter, labeled `item_type` | `packages/tts/src/index.ts` — `PlaybackQueue`'s `onError` callback |
| `streamtool_connector_state` | Observable gauge, labeled `platform`/`state` (1 = current, 0 = not) | `twitch`/`tiktok`/`youtube` connectors' `connect()`/`disconnect()` |

Every one of these is safe to call unconditionally, with no
`if (OTEL_ENABLED)` check at the call site — `@opentelemetry/api`'s
meter/tracer are themselves no-op until an SDK registers a real provider
(confirmed by reading `@opentelemetry/api`'s `NoopMeter`/`NoopTracer` source:
`NoopCounterMetric.add()` and `NoopHistogramMetric.record()` are empty
function bodies). `initOtel()` is the only thing that ever registers a real
provider, and it only runs when `OTEL_ENABLED=true`.

### Pointing an OTel Collector at these services

Any OTel Collector configured to receive OTLP will work — Grafana Alloy,
the vanilla `otel/opentelemetry-collector-contrib` image, a vendor's
managed collector, etc. Minimal example (Grafana Alloy/Collector-shaped,
exporting to Tempo for traces and a Prometheus remote-write endpoint for
metrics — swap the exporters for whatever your backend expects):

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

service:
  pipelines:
    traces:
      receivers: [otlp]
      exporters: [otlp/tempo]
    metrics:
      receivers: [otlp]
      exporters: [prometheusremotewrite]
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
all show up as spans in one trace for that request. Historically that
stopped at the Redis boundary: `StreamEvent`, the payload written to the
`STREAM_EVENTS_STREAM` Redis Stream and read by every consumer group, didn't
carry a trace ID/span context, so a single donation event's journey across
`twitch` → `core` → `tts` showed up as disconnected per-service traces with
no way to link them beyond eyeballing timestamps/event IDs.

**Fixed** (M8 in `docs/ENGINEERING-REVIEW-2026-08-07.md`) — `publishEvent`
now injects the active span's W3C `traceparent` into the stream entry as an
extra field alongside `data`, and `consumeEventsGroup` extracts it back into
a real `Context` before invoking `onEvent`, so whatever spans that handler
creates (or that auto-instrumentation captures inside it) parent onto the
producer's trace instead of starting a new disconnected one. See
`redis-bus.ts`'s `publishEvent`/`dispatch` for the implementation.

This uses `@opentelemetry/api`'s propagation/context primitives directly
(not a dynamic import), matching how `metrics.ts` already does — both are
no-op by construction when `OTEL_ENABLED` is unset (see this doc's "Why
opt-in" section above), so there's no cost or behavior change on an install
that hasn't turned tracing on. Commands (`OutboundCommand`, sent over plain
pub/sub via `publishCommand`) are **not** covered — every command subscriber
intentionally wants every command addressed to its own `target`, which is a
genuinely different (broadcast, not point-to-point) semantics from the
events stream, and wasn't part of what M8 flagged.

### Alerting

The metrics table above (DLQ depth, consumer lag/pending, core's event
backlog) are exactly the numbers the engineering review's M9 finding flagged
as "the right metrics exist... but nothing alerts on them." Ready-to-use
Prometheus alerting rules for all four live in
[`alerts.prometheus.yml`](./alerts.prometheus.yml) — add its path to your
Prometheus `rule_files:`, or if you're on Kubernetes with Prometheus
Operator, set `prometheusRule.enabled: true` in this chart's `values.yaml`
instead (`helm/streamtool/templates/prometheusrule.yaml` renders the
identical rule set as a `PrometheusRule` CRD). See that file's own header
comment for what it does and doesn't cover — notably, readiness-failure
alerting isn't included by default since it depends on infrastructure
(kube-state-metrics, or an external healthcheck watcher for docker-compose
installs) this repo doesn't provide.

## Health checks

`/health` (liveness) vs. `/ready` (dependency-aware readiness) — already
implemented per O1–O3 in the engineering review, not part of this pass. See
`packages/shared/src/readiness.ts`.
