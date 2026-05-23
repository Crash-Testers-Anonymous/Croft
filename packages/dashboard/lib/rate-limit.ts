/**
 * IP-based fixed-window rate limiter — same shape as packages/public-api/src/rateLimit.ts.
 * In-memory only: the dashboard is a single-process deployment (see Helm chart), so there's no
 * cross-replica state to share. Used to put a floor on local-login brute-forcing, since
 * createFirstAdmin often means the local account is the ONLY account and this route is reachable
 * pre-auth by definition.
 */
const WINDOW_MS = Number(process.env.DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS ?? 10 * 60_000);
const MAX_ATTEMPTS = Number(process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX ?? 10);

interface Window {
  count: number;
  resetAt: number;
}

const windows = new Map<string, Window>();

// Bounds memory under a distributed-IP flood — an attacker rotating source IPs fills this map
// faster than windows expire. Evict the oldest-to-reset entries once it grows too large.
const MAX_TRACKED_IPS = 50_000;

/**
 * Next.js Route Handlers don't expose the raw socket peer address the way Express does — only
 * whatever's in the request headers. Every real deployment path (Helm's Traefik ingress, a
 * self-hosted reverse proxy in front of docker-compose) sets X-Forwarded-For; a request with no
 * proxy in front and no header at all buckets under a shared 'direct' key, which still puts a
 * floor on abuse rather than being unlimited.
 */
function clientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || 'direct';
}

/** Returns true if the request should be allowed, false if it's over the limit. */
export function checkLoginRateLimit(req: Request): boolean {
  const ip = clientIp(req);
  const now = Date.now();
  let win = windows.get(ip);
  if (!win || win.resetAt <= now) {
    win = { count: 0, resetAt: now + WINDOW_MS };
    if (windows.size >= MAX_TRACKED_IPS) {
      const oldest = windows.keys().next().value;
      if (oldest !== undefined) windows.delete(oldest);
    }
    windows.set(ip, win);
  }
  win.count++;
  return win.count <= MAX_ATTEMPTS;
}
