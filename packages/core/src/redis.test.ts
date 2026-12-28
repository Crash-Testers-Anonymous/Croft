/**
 * Unit tests for redis.ts's own logic (publishActionsChanged/subscribeToActionsChanged/
 * tryAcquireCooldown) — everything else re-exported from this file (publishCommand,
 * consumeEventsGroup, etc.) is @streamtool/shared's and already covered there. tryAcquireCooldown
 * backs the cooldown gate on every single action-trigger match (see executor.ts), so its
 * short-circuit-when-disabled and NX-atomicity behavior is worth locking down directly rather
 * than only incidentally via http.integration.test.ts's /songqueue route test.
 */
import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { publishActionsChanged, subscribeToActionsChanged, tryAcquireCooldown } from './redis.js';

function fakeRedis(overrides: Partial<Redis> = {}): Redis {
  return {
    publish: vi.fn().mockResolvedValue(1),
    set: vi.fn().mockResolvedValue('OK'),
    subscribe: vi.fn((_channel: string, cb?: (err: Error | null) => void) => cb?.(null)),
    on: vi.fn(),
    ...overrides,
  } as unknown as Redis;
}

describe('tryAcquireCooldown', () => {
  it('short-circuits to true without touching Redis when cooldownMs <= 0 (cooldown disabled)', async () => {
    const redis = fakeRedis();
    const acquired = await tryAcquireCooldown(redis, 1, 'global', undefined, 0);
    expect(acquired).toBe(true);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('acquires the cooldown via an atomic SET NX/PX and returns true on first acquire', async () => {
    const redis = fakeRedis();
    const acquired = await tryAcquireCooldown(redis, 42, 'global', undefined, 5000);
    expect(acquired).toBe(true);
    expect(redis.set).toHaveBeenCalledWith('streamtool:cooldown:42:_', '1', 'PX', 5000, 'NX');
  });

  it('returns false when the key already exists (SET NX returns null)', async () => {
    const redis = fakeRedis({ set: vi.fn().mockResolvedValue(null) });
    const acquired = await tryAcquireCooldown(redis, 42, 'global', undefined, 5000);
    expect(acquired).toBe(false);
  });

  it('does not stop a redelivered event by the cooldown it took itself', async () => {
    const redis = fakeRedis({
      set: vi.fn().mockResolvedValue(null),
      get: vi.fn().mockResolvedValue('event-1'),
    });
    const acquire = (owner: string, again: boolean) =>
      tryAcquireCooldown(redis, 42, 'global', undefined, 5000, owner, again);
    expect(await acquire('event-1', true)).toBe(true);
    expect(await acquire('event-2', true)).toBe(false);
    expect(await acquire('event-1', false)).toBe(false);
  });

  it('scopes the cooldown key per-user when scope is per-user', async () => {
    const redis = fakeRedis();
    await tryAcquireCooldown(redis, 7, 'per-user', 'viewer-123', 1000);
    expect(redis.set).toHaveBeenCalledWith(
      'streamtool:cooldown:7:viewer-123',
      '1',
      'PX',
      1000,
      'NX',
    );
  });

  it('falls back to the shared "_" key for per-user scope with no userId', async () => {
    const redis = fakeRedis();
    await tryAcquireCooldown(redis, 7, 'per-user', undefined, 1000);
    expect(redis.set).toHaveBeenCalledWith('streamtool:cooldown:7:_', '1', 'PX', 1000, 'NX');
  });
});

describe('publishActionsChanged / subscribeToActionsChanged', () => {
  it('publishes on the actions-changed channel', async () => {
    const redis = fakeRedis();
    await publishActionsChanged(redis);
    expect(redis.publish).toHaveBeenCalledWith('streamtool:core:actions-changed', '1');
  });

  it('subscribes to the actions-changed channel and invokes onChange only for matching messages', () => {
    let messageHandler: ((channel: string, message: string) => void) | undefined;
    const subscriber = fakeRedis({
      on: vi.fn((event: string, cb: (channel: string, message: string) => void) => {
        if (event === 'message') messageHandler = cb;
        return subscriber;
      }) as unknown as Redis['on'],
    });
    const onChange = vi.fn();
    subscribeToActionsChanged(subscriber, onChange);

    expect(subscriber.subscribe).toHaveBeenCalledWith(
      'streamtool:core:actions-changed',
      expect.any(Function),
    );

    messageHandler?.('streamtool:core:actions-changed', '1');
    expect(onChange).toHaveBeenCalledTimes(1);

    messageHandler?.('some-other-channel', '1');
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
