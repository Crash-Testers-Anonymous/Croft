/**
 * OpenTelemetry SDK initialization — strictly opt-in, disabled by default.
 *
 * WHY opt-in: this project is run by other self-hosted operators, not just
 * the maintainer. Someone who doesn't want the overhead/exposure of
 * metrics/tracing must be able to run every service with genuinely zero
 * telemetry code paths active — not "the exporter silently no-ops because
 * it can't reach anything", but the SDK never even being imported into the
 * process. `initOtel()` checks `OTEL_ENABLED` FIRST and does a dynamic
 * `import()` of `@opentelemetry/sdk-node` (and the instrumentation
 * packages) only if it's true, so the modules are never loaded into memory
 * — not required, not parsed, not executed — when an operator hasn't asked
 * for this. See otel.test.ts for a test asserting this by checking that
 * `import()` is never reached when the env var is unset.
 *
 * WHY OpenTelemetry (not Prometheus-client / a vendor SDK): OTLP is the
 * vendor-neutral wire protocol every serious backend (Grafana/Tempo/Mimir,
 * Datadog, Honeycomb, Jaeger, etc.) can ingest. Baking in a Prometheus
 * client or a proprietary vendor's SDK would force every operator onto one
 * specific tool; OTel lets each operator point this at whatever they run.
 *
 * WHY no custom env var names: every env var this reads (`OTEL_ENABLED` is
 * the only one THIS file invents) is a standard OTel SDK-autoconfiguration
 * variable that `@opentelemetry/sdk-node`'s `NodeSDK` constructor already
 * reads on its own when constructed with no explicit `traceExporter`/
 * `metricReaders` — see docs/operate/observability.md for the full list
 * (OTEL_EXPORTER_OTLP_ENDPOINT, OTEL_EXPORTER_OTLP_PROTOCOL,
 * OTEL_SERVICE_NAME, OTEL_RESOURCE_ATTRIBUTES, etc.). Verified against
 * @opentelemetry/sdk-node's own create-from-env.ts / sdk.ts source, not
 * assumed.
 *
 * Custom metrics (see metrics.ts) are always instrumented in application
 * code (e.g. `meter.createCounter(...).add(1)` in executor.ts) — never
 * gated behind an `if (otelEnabled)` check at the call site. That's safe
 * and cheap because `@opentelemetry/api`'s meter/tracer are themselves
 * no-op until an SDK registers a real provider (see NoopMeter/NoopTracer in
 * @opentelemetry/api — `NoopCounterMetric.add()` and
 * `NoopHistogramMetric.record()` are empty function bodies). `initOtel()`
 * is the only thing that ever registers a real provider, and it only runs
 * when OTEL_ENABLED=true.
 *
 * IMPORTANT ESM CAVEAT — read before assuming "call initOtel() at the top
 * of index.ts" is sufficient for full auto-instrumentation coverage: this
 * codebase is full ESM (`"type": "module"`, NodeNext). Node's ESM loader
 * resolves and evaluates an ENTIRE static import graph before any
 * application code in the entry module runs — so by the time `main()`
 * calls `initOtel()`, express/pg/ioredis have typically already been
 * loaded via that file's own (and its dependencies') static imports, which
 * is too late for OTel's require/import-hooking auto-instrumentation to
 * patch them. Verified empirically, not assumed (see otel-preload.ts's own
 * header comment for the timing test). The reliable fix, and Node/OTel's
 * own documented answer to this, is preloading via `--import` (NODE_OPTIONS)
 * — see otel-preload.ts and docs/operate/observability.md. Each service's
 * `initOtel()` call in its own index.ts is kept as a best-effort fallback
 * (still gets the SDK/resource/custom-metrics pipeline running even
 * without the preload flag), but full http/express/pg/ioredis span
 * coverage requires the preload.
 */

let started = false;

/**
 * Call once, as early as possible in each service's entrypoint. No-op if
 * OTEL_ENABLED is unset/false/anything other than "true" — including no
 * dynamic import of the SDK in that case, so there's no meaningful cost to
 * leaving this call in every service's index.ts.
 *
 * `serviceName` is optional — if omitted, NodeSDK falls back to reading the
 * standard `OTEL_SERVICE_NAME` env var itself (see this file's header
 * comment). otel-preload.ts (used via `--import`) omits it for exactly this
 * reason, since a single generic preload script has no way to know which
 * service it's running in other than that env var.
 */
export async function initOtel(serviceName?: string): Promise<void> {
  if (started) return;
  if (process.env.OTEL_ENABLED !== 'true') return;
  started = true;

  // Dynamic import, not a top-level static import — this is the load-bearing line for "disabled
  // means genuinely not loaded", not just "loaded but inert". A static `import { NodeSDK } from
  // '@opentelemetry/sdk-node'` at the top of this file would pull the whole SDK (and its
  // dependency tree: exporters for logs/metrics/traces across otlp-http/grpc/proto, the
  // Prometheus exporter, etc. — see @opentelemetry/sdk-node's own package.json) into every
  // process's module graph regardless of this env check.
  const [
    { NodeSDK },
    { HttpInstrumentation },
    { ExpressInstrumentation },
    { PgInstrumentation },
    { IORedisInstrumentation },
    { LoggerProvider, BatchLogRecordProcessor },
    { OTLPLogExporter },
    { logs },
    { resourceFromAttributes },
  ] = await Promise.all([
    import('@opentelemetry/sdk-node'),
    import('@opentelemetry/instrumentation-http'),
    import('@opentelemetry/instrumentation-express'),
    import('@opentelemetry/instrumentation-pg'),
    import('@opentelemetry/instrumentation-ioredis'),
    import('@opentelemetry/sdk-logs'),
    import('@opentelemetry/exporter-logs-otlp-http'),
    import('@opentelemetry/api-logs'),
    import('@opentelemetry/resources'),
  ]);

  // Logs pipeline — separate from NodeSDK because NodeSDK itself doesn't accept a
  // logRecordProcessors option across the SDK versions this repo pins. OTLPLogExporter with no
  // args reads the same standard OTEL_EXPORTER_OTLP_ENDPOINT / OTEL_EXPORTER_OTLP_LOGS_ENDPOINT /
  // OTEL_EXPORTER_OTLP_HEADERS env vars as the trace/metric exporters (see this file's header
  // comment on "no custom env var names") — Loki's OTLP ingest is the target, see
  // docs/operate/observability.md. logger.ts's emitOtelLogRecord bridges every structured log line here
  // once this LoggerProvider is registered; before this runs it's a no-op, same as metrics.
  const loggerProvider = new LoggerProvider({
    ...(serviceName ? { resource: resourceFromAttributes({ 'service.name': serviceName }) } : {}),
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  });
  logs.setGlobalLoggerProvider(loggerProvider);

  // No explicit traceExporter/metricReaders passed — NodeSDK reads OTEL_EXPORTER_OTLP_ENDPOINT,
  // OTEL_EXPORTER_OTLP_PROTOCOL, OTEL_TRACES_EXPORTER, OTEL_METRICS_EXPORTER, etc. itself (see
  // this file's header comment). `serviceName` sets the `service.name` resource attribute so
  // an operator's backend can tell `core`'s spans/metrics apart from `tts`'s.
  const sdk = new NodeSDK({
    serviceName,
    instrumentations: [
      // Covers the review's "HTTP request count, latency and error rate" metric and general
      // request tracing.
      new HttpInstrumentation(),
      new ExpressInstrumentation(),
      // Covers "PostgreSQL pool usage and wait time" via query spans/duration — see
      // docs/operate/observability.md for the caveat that pool-level (idle/waiting count) metrics
      // aren't something this instrumentation exposes; only query-level spans/timings are.
      new PgInstrumentation(),
      // Covers "Redis subscriber status and reconnects" via command spans; connection-level
      // events aren't covered (see metrics.ts's connectorConnectionState for the gap this
      // leaves and how it's filled manually per-connector).
      new IORedisInstrumentation(),
    ],
  });

  sdk.start();

  // Best-effort flush on exit — registerGracefulShutdown (see shutdown.ts) already closes
  // Redis/Postgres/the HTTP server; this additionally makes sure whatever spans/metrics were
  // in flight get exported before the process actually exits, rather than being dropped.
  const shutdown = () => {
    void sdk.shutdown().catch(() => {});
    void loggerProvider.shutdown().catch(() => {});
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

/** Test-only escape hatch, mirroring core/src/logging.ts's `_resetSessionCacheForTests` pattern
 * — otel.test.ts asserts initOtel() is idempotent per-process, so needs to reset the module-level
 * `started` flag between test cases. */
export function _resetOtelStateForTests(): void {
  started = false;
}
