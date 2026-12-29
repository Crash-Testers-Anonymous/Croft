import { NextResponse } from 'next/server';

// Same-origin proxy for Grafana Faro RUM events — the browser SDK (see
// components/faro-init.tsx) posts here instead of directly to FARO_COLLECTOR_URL. Two reasons
// this indirection exists rather than pointing the SDK straight at the collector:
//
// 1. The collector sits behind HTTP Basic Auth (see docs/operate/observability.md and the homelab
//    grafana-stack chart's collectionIngress.auth). Basic Auth credentials must never be baked
//    into client-side JS — anything under NEXT_PUBLIC_* ships to every browser tab and is
//    trivially readable from the network tab / bundle. FARO_BASIC_AUTH_USER/PASSWORD below are
//    server-only env vars (no NEXT_PUBLIC_ prefix), attached here where they never reach the
//    browser.
// 2. Avoids a cross-origin request (and the collector needing CORS headers) entirely — the
//    browser only ever talks to its own origin.
//
// No-op (204, not forwarded) when FARO_COLLECTOR_URL is unset, so a dashboard instance that
// hasn't opted into RUM doesn't error on every page load's beforeunload beacon.
export async function POST(request: Request) {
  const collectorUrl = process.env.FARO_COLLECTOR_URL;
  if (!collectorUrl) {
    return NextResponse.json({ status: 'faro disabled' }, { status: 204 });
  }

  const body = await request.text();
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const user = process.env.FARO_BASIC_AUTH_USER;
  const password = process.env.FARO_BASIC_AUTH_PASSWORD;
  if (user && password) {
    headers.authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  }

  try {
    const upstream = await fetch(collectorUrl, { method: 'POST', headers, body });
    return new NextResponse(null, { status: upstream.ok ? 202 : upstream.status });
  } catch {
    // Never let a RUM-collection failure surface to the end user — best-effort telemetry only.
    return new NextResponse(null, { status: 202 });
  }
}
