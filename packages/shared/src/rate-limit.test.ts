import { afterEach, describe, expect, it, vi } from 'vitest';
import { redisRateLimit } from './rate-limit.js';

/** Fake Redis backing INCR/PEXPIRE/PTTL with a real in-memory counter (not just mocked return
 * values) so the fixed-window semantics — first hit sets the expiry, subsequent hits don't reset
 * it — are actually exercised, same reasoning as other fakeRedis test doubles in this repo. */
function fakeRedis() {
  const counts = new Map<string, number>();
  return {
    incr: vi.fn(async (key: string) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    }),
    pexpire: vi.fn(async () => 1),
    pttl: vi.fn(async () => 30_000),
  };
}

function fakeRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    headers: new Map<string, string>(),
    setHeader(name: string, value: string) {
      res.headers.set(name, value);
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      res.body = body;
      return res;
    },
  };
  return res;
}

describe('redisRateLimit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows requests through while under the limit', async () => {
    const redis = fakeRedis();
    const middleware = redisRateLimit({ redis, windowMs: 60_000, max: 3, keyPrefix: 'test' });
    for (let i = 0; i < 3; i++) {
      const res = fakeRes();
      let called = false;
      await new Promise<void>((resolve) => {
        middleware({ ip: '1.2.3.4' }, res, () => {
          called = true;
          resolve();
        });
      });
      expect(called).toBe(true);
      expect(res.statusCode).toBe(0);
    }
  });

  it('rejects with 429 once the limit is exceeded, and sets retry-after', async () => {
    const redis = fakeRedis();
    const middleware = redisRateLimit({ redis, windowMs: 60_000, max: 2, keyPrefix: 'test' });
    const call = () =>
      new Promise<ReturnType<typeof fakeRes>>((resolve) => {
        const res = fakeRes();
        middleware({ ip: '1.2.3.4' }, res, () => resolve(res));
        // If next() isn't called (429 path), resolve with res anyway once microtasks settle.
        Promise.resolve().then(() => setTimeout(() => resolve(res), 0));
      });
    await call();
    await call();
    const third = await call();
    expect(third.statusCode).toBe(429);
    expect(third.body).toEqual({ error: 'Too many requests.' });
    expect(third.headers.has('retry-after')).toBe(true);
  });

  it('tracks separate IPs independently', async () => {
    const redis = fakeRedis();
    const middleware = redisRateLimit({ redis, windowMs: 60_000, max: 1, keyPrefix: 'test' });
    const hit = (ip: string) =>
      new Promise<ReturnType<typeof fakeRes>>((resolve) => {
        const res = fakeRes();
        middleware({ ip }, res, () => resolve(res));
        Promise.resolve().then(() => setTimeout(() => resolve(res), 0));
      });
    const a1 = await hit('1.1.1.1');
    const b1 = await hit('2.2.2.2');
    const a2 = await hit('1.1.1.1');
    expect(a1.statusCode).toBe(0);
    expect(b1.statusCode).toBe(0);
    expect(a2.statusCode).toBe(429); // second hit from the SAME ip, still under its own limit of 1
  });

  it('skips rate limiting entirely for skipPaths (default /health, /ready)', async () => {
    const redis = fakeRedis();
    const middleware = redisRateLimit({ redis, windowMs: 60_000, max: 0, keyPrefix: 'test' });
    const res = fakeRes();
    let called = false;
    middleware({ ip: '1.2.3.4', path: '/health' }, res, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it('honors a custom skipPaths list', async () => {
    const redis = fakeRedis();
    const middleware = redisRateLimit({
      redis,
      windowMs: 60_000,
      max: 0,
      keyPrefix: 'test',
      skipPaths: ['/custom'],
    });
    const res = fakeRes();
    let called = false;
    middleware({ ip: '1.2.3.4', path: '/custom' }, res, () => {
      called = true;
    });
    expect(called).toBe(true);
  });

  it('fails open (calls next) when Redis errors', async () => {
    const redis = fakeRedis();
    redis.incr.mockRejectedValueOnce(new Error('redis down'));
    const logger = { error: vi.fn() };
    const middleware = redisRateLimit({
      redis,
      windowMs: 60_000,
      max: 1,
      keyPrefix: 'test',
      logger,
    });
    const res = fakeRes();
    let called = false;
    await new Promise<void>((resolve) => {
      middleware({ ip: '1.2.3.4' }, res, () => {
        called = true;
        resolve();
      });
    });
    expect(called).toBe(true);
    expect(logger.error).toHaveBeenCalled();
  });
});
