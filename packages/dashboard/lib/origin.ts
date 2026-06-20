/**
 * Resolves the dashboard's own public-facing origin for constructing absolute redirect URLs
 * (OAuth redirect_uri, post-logout redirect, login-error redirects, etc.).
 *
 * This exists because `new URL(req.url).origin` — the obvious approach, and what every one of
 * these routes used before — is unreliable under this app's actual deployment shape. next.config.ts
 * sets `output: 'standalone'`, and the auto-generated standalone server.js binds using
 * `process.env.HOSTNAME`/`PORT` rather than the incoming request's Host header; that same
 * server-side hostname leaks into how Next reconstructs `Request.url` for App Router Route
 * Handlers. Docker sets `HOSTNAME` to the container's own short ID by default (nothing in this
 * repo overrode it), so in practice `new URL(req.url).origin` resolved to something like
 * `http://2bcb32372e87:3000` — a hostname unresolvable outside the container, and critically, a
 * DIFFERENT host than whatever the browser is actually on. That mismatch breaks the OAuth
 * state-cookie round trip specifically: the cookie is scoped to the real host the browser
 * connected to, the provider redirects back through this fake host instead, and the cookie never
 * comes along — surfaces as "OAuth state mismatch," not as an obviously hostname-related error.
 *
 * Fix: prefer `DASHBOARD_PUBLIC_URL` (already documented in .env.example for exactly this
 * purpose, previously only used for the Platforms page's *display* text, not wired into any
 * actual redirect logic) when it's configured — a fixed value, not derived from any per-request
 * state, so it can't reproduce this bug. Falls back to reading the real `Host`/`X-Forwarded-Host`
 * header directly for local dev where `DASHBOARD_PUBLIC_URL` is left blank — `req.headers` is
 * the raw, standard Fetch API header map (unaffected by the URL-reconstruction quirk above,
 * which is specific to how Next builds `Request.url`/`NextUrl`, not to header transmission).
 * `X-Forwarded-Host` is only trusted when `DASHBOARD_TRUST_PROXY=true`, mirroring
 * rate-limit.ts's identical gate on `X-Forwarded-For` for the same reason: it's
 * client-controlled unless something in front of this process is guaranteed to overwrite it.
 */
const TRUST_PROXY = process.env.DASHBOARD_TRUST_PROXY === 'true';

type HeaderGetter = Pick<Headers, 'get'>;

function fromHeaders(headers: HeaderGetter, fallbackProtocol: string): string {
  const configured = process.env.DASHBOARD_PUBLIC_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  const forwardedHost = TRUST_PROXY ? headers.get('x-forwarded-host') : null;
  const host = forwardedHost ?? headers.get('host');
  if (!host) {
    // Should be unreachable for any real HTTP request, but fail loudly rather than fall back to
    // req.url's origin here — that's the exact bug this function exists to avoid repeating.
    throw new Error(
      "Could not determine the dashboard's public origin (no Host header on the request) — set DASHBOARD_PUBLIC_URL in .env.",
    );
  }

  const forwardedProto = TRUST_PROXY ? headers.get('x-forwarded-proto') : null;
  const protocol = forwardedProto ?? fallbackProtocol;

  return `${protocol}://${host}`;
}

/** For Route Handlers, which get a real `Request`. */
export function resolveOrigin(req: Request): string {
  // req.url's *protocol* isn't part of the bug above (only the host/port Next derives from its
  // own server config is wrong) — safe to trust it as the fallback when nothing forwarded a proto.
  const fallbackProtocol = new URL(req.url).protocol.replace(':', '');
  return fromHeaders(req.headers, fallbackProtocol);
}

/**
 * For Server Components, which don't get a `Request` object at all — reads the same incoming
 * headers via `next/headers`'s `headers()`. This backs the Platforms page's copy-pasteable
 * display text, not an actual redirect, so it's deliberately soft where resolveOrigin() above is
 * strict: no Host header at all just falls back to a plain `localhost:3000` guess (the common
 * local-dev case) rather than throwing — DASHBOARD_PUBLIC_URL is still the reliable way to pin
 * this exactly for a real deployment.
 */
export async function resolveOriginFromRequestHeaders(): Promise<string> {
  const { headers } = await import('next/headers');
  const h = await headers();
  try {
    return fromHeaders(h, 'http');
  } catch {
    return 'http://localhost:3000';
  }
}
