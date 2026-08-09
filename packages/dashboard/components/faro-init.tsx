'use client';

import { useEffect } from 'react';

/**
 * Grafana Faro RUM (real user monitoring) — strictly opt-in via NEXT_PUBLIC_FARO_ENABLED,
 * mirroring the backend services' OTEL_ENABLED/PYROSCOPE_ENABLED contract in
 * packages/shared/src/otel.ts and pyroscope.ts. Only NEXT_PUBLIC_* vars are readable here
 * (Next.js inlines them at build time into the client bundle) — the collector URL and any auth
 * live server-side in app/api/faro-collect/route.ts, which this always posts to instead of the
 * real collector. See that file's header comment for why.
 *
 * Dynamic `import()` inside the effect, not a top-level import, so the SDK (and its tracing
 * instrumentation) is never pulled into the client bundle for an operator who hasn't opted in.
 */
export function FaroInit() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_FARO_ENABLED !== 'true') return;

    let disposed = false;
    void (async () => {
      const [{ initializeFaro, getWebInstrumentations }, { TracingInstrumentation }] =
        await Promise.all([
          import('@grafana/faro-web-sdk'),
          import('@grafana/faro-web-tracing'),
        ]);
      if (disposed) return;

      initializeFaro({
        url: '/api/faro-collect',
        app: {
          name: process.env.NEXT_PUBLIC_FARO_APP_NAME ?? 'streamtool-dashboard',
          version: process.env.NEXT_PUBLIC_FARO_APP_VERSION ?? 'dev',
          environment: process.env.NEXT_PUBLIC_FARO_ENVIRONMENT ?? 'development',
        },
        instrumentations: [
          ...getWebInstrumentations(),
          // Links frontend fetch/XHR spans to backend Tempo traces started by otel.ts's
          // HttpInstrumentation — same trace, browser tab to backend service.
          new TracingInstrumentation(),
        ],
      });
    })();

    return () => {
      disposed = true;
    };
  }, []);

  return null;
}
