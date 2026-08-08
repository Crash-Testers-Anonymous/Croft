/**
 * Redis-backed fixed-window rate limiter (H6 in the engineering review — live-verified core has
 * no rate limiting at all: 300 concurrent authenticated requests to /commands all returned 200 in
 * ~1s). Unlike public-api's in-memory limiter (packages/public-api/src/rateLimit.ts — correct for
 * that service, which has no Redis and is process-local by design), core already has Redis wired
 * for cooldowns/pubsub, so a Redis-backed counter is the natural fit and gives this some headroom
 * if core is ever run with a StatefulSet ordinal-pinned identity across a restart, unlike a
 * purely in-memory counter that resets on every deploy.
 *
 * Scoped by client IP rather than by SERVICE_TOKEN: every caller in this single-tenant deployment
 * presents the same bearer token, so per-token limiting would be one shared bucket for every
 * legitimate integration and give no isolation between "one misbehaving integration" and
 * "everything else" — the exact failure mode H6 flags (one buggy integration or a leaked token
 * saturating the only service holding business logic). Per-IP at least isolates a single
 * misbehaving caller's source.
 */
export interface MinimalRateLimitRequest {
  ip?: string;
  path?: string;
  socket?: { remoteAddress?: string };
}

export interface MinimalRateLimitResponse {
  setHeader(name: string, value: string): void;
  status(code: number): MinimalRateLimitResponse;
  json(body: unknown): MinimalRateLimitResponse;
}

export type MinimalRateLimitNext = () => void;

/** Minimal surface this needs from an ioredis client — INCR + PEXPIRE + PTTL, no dependency on
 * the `ioredis` package's own types so this stays as framework/driver-agnostic as the rest of
 * this file's minimal-interface convention. */
export interface RateLimitRedis {
  incr(key: string): Promise<number>;
  pexpire(key: string, ms: number): Promise<number>;
  pttl(key: string): Promise<number>;
}

export interface RedisRateLimitOptions {
  redis: RateLimitRedis;
  /** Window duration in ms. */
  windowMs: number;
  /** Max requests allowed per client IP per window. */
  max: number;
  /** Redis key prefix — namespace per route group if you want independent limits for different
   * route groups sharing one Redis instance. */
  keyPrefix: string;
  /** Exact paths exempted from rate limiting — e.g. health/readiness probes, same reasoning
   * requireServiceToken's own publicPaths documents: throttling health checks causes false
   * unready states. Default ['/health', '/ready'], matching requireServiceToken's default. */
  skipPaths?: string[];
  logger?: { error: (message: string, meta?: Record<string, unknown>) => void };
}

function clientIp(req: MinimalRateLimitRequest): string {
  return req.ip ?? req.socket?.remoteAddress ?? 'unknown';
}

/**
 * Returns Express-shaped rate-limiting middleware. Fixed-window (not sliding/token-bucket) via a
 * plain INCR + PEXPIRE-on-first-hit — simple, and the imprecision at window boundaries (a burst
 * spanning two adjacent windows can briefly exceed `max`) is an acceptable trade for a floor
 * against sustained abuse, not a precise quota system. Fails OPEN on a Redis error (logs it, lets
 * the request through) — a Redis blip should not take down the one service holding business
 * logic, which is exactly the failure mode this exists to guard against in the first place.
 */
export function redisRateLimit(options: RedisRateLimitOptions) {
  const { redis, windowMs, max, keyPrefix, skipPaths = ['/health', '/ready'], logger } = options;
  return (
    req: MinimalRateLimitRequest,
    res: MinimalRateLimitResponse,
    next: MinimalRateLimitNext,
  ): void => {
    if (req.path !== undefined && skipPaths.includes(req.path)) {
      next();
      return;
    }
    const key = `${keyPrefix}:${clientIp(req)}`;
    // Wrapped in try/catch around the whole synchronous call, not just a Promise .catch() — a
    // Redis client that doesn't implement one of these methods (a hand-rolled test double, or a
    // misconfigured driver) throws SYNCHRONOUSLY when the method itself doesn't exist, which a
    // .catch() chained off its return value would never see. Fails open in both cases identically.
    try {
      Promise.resolve(redis.incr(key))
        .then(async (count) => {
          if (count === 1) await redis.pexpire(key, windowMs);
          if (count > max) {
            const ttlMs = await redis.pttl(key).catch(() => windowMs);
            res.setHeader('retry-after', String(Math.ceil(Math.max(ttlMs, 0) / 1000)));
            res.status(429).json({ error: 'Too many requests.' });
            return;
          }
          next();
        })
        .catch((err) => {
          logger?.error('rate limit check failed, allowing request through', { error: err });
          next();
        });
    } catch (err) {
      logger?.error('rate limit check failed, allowing request through', { error: err });
      next();
    }
  };
}
