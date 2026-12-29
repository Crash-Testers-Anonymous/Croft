/**
 * ESM preload entrypoint for OpenTelemetry — NOT imported by any service's application code.
 * Used via Node's `--import` flag (NODE_OPTIONS), which is the only mechanism that reliably
 * initializes OTel's http/express/pg/ioredis instrumentation BEFORE those modules are first
 * loaded in a full-ESM codebase like this one.
 *
 * WHY THIS FILE EXISTS (the ESM nuance, verified empirically, not assumed): Node's ESM loader
 * resolves and evaluates an entire static import graph before any application code in the entry
 * module runs. A call to `initOtel()` placed at the top of e.g. packages/core/src/index.ts
 * happens AFTER express/pg/ioredis have already been loaded via that file's own (and its
 * dependencies') static imports — even a top-level `await` inside an imported sibling module
 * does not block the *next* sibling import from starting evaluation, it only blocks code that
 * comes after it in the same file. Confirmed by direct timing test. Auto-instrumentation patches
 * modules as they're required/imported for the first time, so initializing after that point
 * means express/pg/ioredis are running un-patched. `--import` (or `--require` for CJS) is Node's
 * own documented answer to this — see
 * https://github.com/open-telemetry/opentelemetry-js/blob/main/doc/esm-support.md — and was
 * confirmed here too: a `--import`'d module's top-level await DOES fully complete before the
 * main entry module's graph is even resolved.
 *
 * Each service's index.ts ALSO calls initOtel() directly (see e.g. core/src/index.ts) as a
 * best-effort fallback for an operator who sets OTEL_ENABLED=true without wiring up this preload
 * — that still gets OTLP export of custom metrics (metrics.ts) and the SDK's own resource/traces
 * pipeline running, but will NOT reliably auto-instrument http/express/pg/ioredis spans, since by
 * then those modules are already loaded. Full auto-instrumentation coverage requires this file
 * via NODE_OPTIONS — see docs/operate/observability.md.
 */
import { initOtel } from './otel.js';

// No serviceName argument — this one script is reused across every service via NODE_OPTIONS, so
// it relies on NodeSDK's own OTEL_SERVICE_NAME env var reading (set per-service in
// docker-compose.yml/Helm, same place PORT/other per-service env already lives) rather than
// baking a service name in here.
await initOtel();
