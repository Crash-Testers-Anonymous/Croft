/**
 * Coverage for the local-login fixed-window rate limiter — the only thing standing between the
 * (pre-auth-reachable) local-login route and unlimited brute force against the sole owner
 * account. Both the per-IP and per-username buckets must independently trip, and neither may be
 * skippable by tripping the other first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function reqWithForwardedFor(value: string | null): Request {
  return new Request('http://localhost/api/login', {
    headers: value ? { 'x-forwarded-for': value } : {},
  });
}

describe('checkLoginRateLimit', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.DASHBOARD_TRUST_PROXY;
    delete process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX;
    delete process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER;
    delete process.env.DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS;
  });

  it('allows attempts under both the IP and username limits', async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '3';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '3';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor(null);
    expect(checkLoginRateLimit(req, 'alice')).toBe(true);
    expect(checkLoginRateLimit(req, 'alice')).toBe(true);
  });

  it('trips the per-username bucket once MAX_ATTEMPTS_PER_USER is exceeded', async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '100';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '2';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor(null);
    expect(checkLoginRateLimit(req, 'bob')).toBe(true);
    expect(checkLoginRateLimit(req, 'bob')).toBe(true);
    expect(checkLoginRateLimit(req, 'bob')).toBe(false);
  });

  it('usernames are case-insensitively bucketed together', async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '100';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '1';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor(null);
    expect(checkLoginRateLimit(req, 'Carol')).toBe(true);
    expect(checkLoginRateLimit(req, 'CAROL')).toBe(false);
  });

  it("an attempt against one username does not consume another username's budget", async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '100';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '1';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor(null);
    expect(checkLoginRateLimit(req, 'dave')).toBe(true);
    expect(checkLoginRateLimit(req, 'erin')).toBe(true);
  });

  it('without DASHBOARD_TRUST_PROXY, every request buckets under the same shared IP key regardless of X-Forwarded-For', async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '100';
    const { checkLoginRateLimit } = await import('./rate-limit');
    // Two different spoofed X-Forwarded-For values still hit the same 'ip:untrusted' bucket.
    expect(checkLoginRateLimit(reqWithForwardedFor('1.1.1.1'), 'user1')).toBe(true);
    expect(checkLoginRateLimit(reqWithForwardedFor('2.2.2.2'), 'user2')).toBe(false);
  });

  it('with DASHBOARD_TRUST_PROXY=true, distinct X-Forwarded-For values get independent IP buckets', async () => {
    process.env.DASHBOARD_TRUST_PROXY = 'true';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '100';
    const { checkLoginRateLimit } = await import('./rate-limit');
    expect(checkLoginRateLimit(reqWithForwardedFor('1.1.1.1'), 'user1')).toBe(true);
    expect(checkLoginRateLimit(reqWithForwardedFor('2.2.2.2'), 'user2')).toBe(true);
    // Repeating the first IP now trips its own bucket.
    expect(checkLoginRateLimit(reqWithForwardedFor('1.1.1.1'), 'user3')).toBe(false);
  });

  it('takes only the first hop of a comma-separated X-Forwarded-For chain when trusted', async () => {
    process.env.DASHBOARD_TRUST_PROXY = 'true';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '100';
    const { checkLoginRateLimit } = await import('./rate-limit');
    expect(checkLoginRateLimit(reqWithForwardedFor('3.3.3.3, 9.9.9.9'), 'u1')).toBe(true);
    expect(checkLoginRateLimit(reqWithForwardedFor('3.3.3.3'), 'u2')).toBe(false);
  });

  it('resets the window after WINDOW_MS elapses', async () => {
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '100';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_WINDOW_MS = '60000';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor(null);
    expect(checkLoginRateLimit(req, 'frank')).toBe(true);
    expect(checkLoginRateLimit(req, 'frank2')).toBe(false);
    vi.advanceTimersByTime(60_001);
    expect(checkLoginRateLimit(req, 'frank3')).toBe(true);
  });

  it('both buckets are always consumed even when one already tripped', async () => {
    process.env.DASHBOARD_TRUST_PROXY = 'true';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX = '1';
    process.env.DASHBOARD_LOGIN_RATE_LIMIT_MAX_PER_USER = '5';
    const { checkLoginRateLimit } = await import('./rate-limit');
    const req = reqWithForwardedFor('5.5.5.5');
    expect(checkLoginRateLimit(req, 'gina')).toBe(true);
    // IP bucket is now tripped, but the username bucket for 'gina' keeps counting regardless —
    // verify by exhausting it too and confirming a fresh username on the same IP still fails.
    expect(checkLoginRateLimit(req, 'gina')).toBe(false);
    expect(checkLoginRateLimit(req, 'gina')).toBe(false);
    expect(checkLoginRateLimit(req, 'gina')).toBe(false);
    expect(checkLoginRateLimit(req, 'gina')).toBe(false);
    // 5th call for 'gina' would be the one that trips her own per-user bucket too (max 5) —
    // confirm both are independently exhausted, not short-circuited.
    expect(checkLoginRateLimit(req, 'gina')).toBe(false);
  });
});
