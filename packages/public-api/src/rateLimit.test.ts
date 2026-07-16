/**
 * rateLimit is public-api's only floor against abuse (see its own doc comment: no Redis, single
 * process, in-memory fixed-window). Untested until now — see docs (item 1 of the testing
 * follow-up) for why that mattered: this is the one component in the whole project reachable
 * directly from the public internet with a real adversary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from './config.js';
import { rateLimit } from './rateLimit.js';

/** Minimal Express req/res stand-in — enough surface for rateLimit's own clientIp/status/json/
 * setHeader calls, nothing more. */
function fakeReqRes(ip: string) {
  const req = { ip, socket: { remoteAddress: ip } } as unknown as Parameters<typeof rateLimit>[0];
  const res = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Parameters<typeof rateLimit>[1];
  const next = vi.fn();
  return { req, res, next };
}

describe('rateLimit', () => {
  const originalWindowMs = config.rateLimitWindowMs;
  const originalMax = config.rateLimitMax;

  beforeEach(() => {
    // Small, deterministic window/max per test rather than the real defaults (60s/60 requests) —
    // keeps every test fast and lets each one exercise the exact boundary it cares about without
    // needing 60 real requests or fake timers.
    config.rateLimitWindowMs = 60_000;
    config.rateLimitMax = 3;
  });

  afterEach(() => {
    config.rateLimitWindowMs = originalWindowMs;
    config.rateLimitMax = originalMax;
  });

  it('allows requests under the limit through', () => {
    const { req, res, next } = fakeReqRes('1.1.1.1');
    for (let i = 0; i < 3; i++) rateLimit(req, res, next);
    expect(next).toHaveBeenCalledTimes(3);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('blocks the request that crosses the limit with 429 and a retry-after header', () => {
    const { req, res, next } = fakeReqRes('2.2.2.2');
    for (let i = 0; i < 3; i++) rateLimit(req, res, next);
    rateLimit(req, res, next);

    expect(next).toHaveBeenCalledTimes(3); // the 4th call did not proceed
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith({ error: 'Too many requests.' });
    expect(res.setHeader).toHaveBeenCalledWith('retry-after', expect.any(Number));
  });

  it('tracks separate windows per IP — one IP tripping the limit does not affect another', () => {
    const a = fakeReqRes('3.3.3.3');
    const b = fakeReqRes('4.4.4.4');
    for (let i = 0; i < 4; i++) rateLimit(a.req, a.res, a.next); // trips a's limit
    rateLimit(b.req, b.res, b.next); // b's first request, well under its own limit

    expect(a.res.status).toHaveBeenCalledWith(429);
    expect(b.res.status).not.toHaveBeenCalled();
    expect(b.next).toHaveBeenCalledTimes(1);
  });

  it('resets the window once resetAt has passed, allowing requests again', () => {
    vi.useFakeTimers();
    try {
      const { req, res, next } = fakeReqRes('5.5.5.5');
      for (let i = 0; i < 4; i++) rateLimit(req, res, next); // trips the limit
      expect(res.status).toHaveBeenCalledWith(429);

      vi.advanceTimersByTime(config.rateLimitWindowMs + 1);

      const status429CallsBefore = (res.status as ReturnType<typeof vi.fn>).mock.calls.length;
      rateLimit(req, res, next); // new window — should proceed, not 429 again
      expect((res.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(status429CallsBefore);
      expect(next).toHaveBeenCalledTimes(4); // 3 allowed in window 1 + 1 allowed in window 2
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to req.socket.remoteAddress when req.ip is unavailable', () => {
    const req = {
      ip: undefined,
      socket: { remoteAddress: '6.6.6.6' },
    } as unknown as Parameters<typeof rateLimit>[0];
    const res = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    } as unknown as Parameters<typeof rateLimit>[1];
    const next = vi.fn();

    rateLimit(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
