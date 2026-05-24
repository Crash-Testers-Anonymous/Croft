/**
 * Fixed-window rate limiter for the local-login route — same shape as
 * packages/public-api/src/rateLimit.ts. In-memory only: the dashboard is a single-process
 * deployment (see Helm chart), so there's no cross-replica state to share. Used to put a floor on
 * local-login brute-forcing, since createFirstAdmin often means the local account is the ONLY
 * account and this route is reachable pre-auth by definition.
 *
 * Two independent buckets, both of which are always consumed:
 *
 * - **per-IP** — the usual shape, but only meaningful when the client address can be trusted.
 * - **per-username** — the one that actually holds when it can't. An attacker rotating source
 *   addresses defeats the IP bucket entirely; guesses against a single account still have to go
 *   through this one. Deliberately more lenient than the IP bucket, because it is also a lockout
 *   surface: someone who knows an admin's username can burn its budget and keep that account out
 *   until the window rolls. Worth it here (the alternative is no protection against the realistic
 *   attack) but it is a real tradeoff, not a free win — a durable fix is per-account exponential
 *   backoff with a persisted counter, which needs a table and belongs in its own change.
 */

const WINDOW_MS = Number(process.env.DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS ?? 10 * 60_000);
const MAX_ATTEMPTS_PER_IP = Number(process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX ?? 10);
const MAX_ATTEMPTS_PER_USER = Number(process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER ?? 20);

/**
 * X-Forwarded-For is client-controlled unless something in front of this process overwrites it, so
 * trusting it unconditionally would make the per-IP bucket free to bypass with a rotating header.
 * Opt in only when a reverse proxy you control (Traefik in the Helm chart, your own nginx/Caddy in
 * front of docker-compose) is guaranteed to set it. Mirrors public-api's
 * `app.set('trust proxy', ...)`, which is off by default for the same reason.
 */
const TRUST_PROXY = process.env.DASHBOARD_TRUST_PROXY === 'true';

interface Window {
  count: number;
  resetAt: number;
}

const windows = new Map<string, Window>();

// Bounds memory under a distributed flood — an attacker rotating keys fills this map faster than
// windows expire. Evict the oldest inserted entry once it grows too large.
const MAX_TRACKED_KEYS = 50_000;

/**
 * Next.js Route Handlers don't expose the raw socket peer address the way Express does, so without
 * a trusted proxy header there is no per-client signal at all and everything buckets under one
 * shared key. That still bounds total attempts; the per-username bucket is what carries the
 * protection in that configuration.
 */
function clientKey(req: Request): string {
  if (!TRUST_PROXY) return 'ip:untrusted';
  const forwarded = req.headers.get('x-forwarded-for');
  return `ip:${forwarded?.split(',')[0]?.trim() || 'direct'}`;
}

/** Increments `key`'s window and reports whether it is still under `max`. */
function consume(key: string, max: number): boolean {
  const now = Date.now();
  let win = windows.get(key);
  if (!win || win.resetAt <= now) {
    win = { count: 0, resetAt: now + WINDOW_MS };
    if (windows.size >= MAX_TRACKED_KEYS) {
      const oldest = windows.keys().next().value;
      if (oldest !== undefined) windows.delete(oldest);
    }
    windows.set(key, win);
  }
  win.count++;
  return win.count <= max;
}

/**
 * Returns true if the attempt should proceed to the (deliberately expensive) bcrypt compare.
 * Both buckets are consumed unconditionally, so tripping one can't be used to skip the other.
 */
export function checkLoginRateLimit(req: Request, username: string): boolean {
  const ipOk = consume(clientKey(req), MAX_ATTEMPTS_PER_IP);
  const userOk = consume(`user:${username.toLowerCase()}`, MAX_ATTEMPTS_PER_USER);
  return ipOk && userOk;
}
