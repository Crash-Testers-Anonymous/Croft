/**
 * Continuous profiling via Pyroscope — strictly opt-in, disabled by default, mirroring otel.ts's
 * contract exactly (same reasons apply: this project runs on other operators' servers, so an
 * operator who doesn't want profiling overhead/exposure must get zero profiler code paths
 * active, not a profiler that's loaded but pointed nowhere).
 *
 * WHY a separate switch from OTEL_ENABLED rather than folding into it: profiling has a real,
 * distinct CPU/memory overhead (continuous wall-clock + heap sampling) that a metrics/tracing
 * operator may not want even if they're fine with OTLP export — see docs/operate/observability.md.
 * `PYROSCOPE_ENABLED` follows the same "checked first, dynamic import only if true" shape as
 * `OTEL_ENABLED` in otel.ts.
 */

let started = false;

/**
 * Call once, as early as possible in each service's entrypoint (right alongside initOtel() — see
 * every service's index.ts). No-op if PYROSCOPE_ENABLED is unset/false/anything other than
 * "true", including no dynamic import of `@pyroscope/nodejs` in that case.
 */
export async function initPyroscope(serviceName: string): Promise<void> {
  if (started) return;
  if (process.env.PYROSCOPE_ENABLED !== 'true') return;
  started = true;

  // Dynamic import — same "genuinely not loaded when disabled" rationale as otel.ts.
  const Pyroscope = await import('@pyroscope/nodejs');

  // PYROSCOPE_SERVER_ADDRESS is this file's one invented env var (mirrors OTEL_EXPORTER_OTLP_ENDPOINT's
  // role for otel.ts) since @pyroscope/nodejs has no standard env-based autoconfiguration of its
  // own to defer to. PYROSCOPE_BASIC_AUTH_USER/PASSWORD cover the nginx basic-auth in front of
  // the collection endpoint (see docs/operate/observability.md and .env.example) — left undefined when
  // unset, which the SDK treats as "no auth header sent".
  Pyroscope.init({
    appName: serviceName,
    serverAddress: process.env.PYROSCOPE_SERVER_ADDRESS ?? 'http://localhost:4040',
    basicAuthUser: process.env.PYROSCOPE_BASIC_AUTH_USER,
    basicAuthPassword: process.env.PYROSCOPE_BASIC_AUTH_PASSWORD,
    tags: {
      environment:
        process.env.OTEL_RESOURCE_ATTRIBUTES?.match(/deployment\.environment=([^,]+)/)?.[1] ??
        'unknown',
    },
  });

  Pyroscope.start();

  // No explicit shutdown hook: @pyroscope/nodejs has no documented stop()/shutdown() API (unlike
  // NodeSDK in otel.ts) — it relies on process exit to stop sampling, same as its own examples.
}

/** Test-only escape hatch, mirroring otel.ts's `_resetOtelStateForTests`. */
export function _resetPyroscopeStateForTests(): void {
  started = false;
}
