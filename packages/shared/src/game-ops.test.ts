import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { claimGameOp, readGameOpResult, runGameOp } from './game-ops.js';
import { consumeEventsGroup, publishEvent } from './redis-bus.js';
import { GUEST_EVENTS_STREAM, STREAM_EVENTS_STREAM, type StreamEvent } from './types.js';

function fakeRedis() {
  const data = new Map<string, string>();
  const set = async (key: string, value: string, ...args: unknown[]) => {
    if (args.includes('NX') && data.has(key)) return null;
    data.set(key, value);
    return 'OK';
  };
  const get = async (key: string) => data.get(key) ?? null;
  return { set: vi.fn(set), get, publish: vi.fn(async () => 1) } as unknown as Redis;
}

describe('runGameOp', () => {
  it('runs once, however often the command arrives', async () => {
    const redis = fakeRedis();
    const run = vi.fn(async () => ({ ok: true }));
    await Promise.all([1, 2, 3].map(() => runGameOp(redis, 'op', 'me', run)));
    expect(run).toHaveBeenCalledTimes(1);
    expect(await readGameOpResult(redis, 'op')).toEqual({ opId: 'op', ok: true });
  });
  it('does not run after core has given up', async () => {
    const redis = fakeRedis();
    expect(await claimGameOp(redis, 'op', 'core-gave-up')).toBe(true);
    const run = vi.fn(async () => ({ ok: true }));
    await runGameOp(redis, 'op', 'me', run);
    expect(run).not.toHaveBeenCalled();
  });
  it('reports a crash as "may have happened"', async () => {
    const redis = fakeRedis();
    await runGameOp(redis, 'op', 'me', async () => {
      throw new Error('boom');
    });
    expect(await readGameOpResult(redis, 'op')).toMatchObject({ ok: false, touched: true });
  });
});

describe('events of a guest channel', () => {
  const draft = {
    platform: 'twitch',
    type: 'chat.message',
    source: { userId: '1', username: 'a', displayName: 'A' },
    data: { text: 'hi' },
  } as const;
  const channel = { kind: 'guest', guestId: 3, login: 'friend' } as const;

  it('are published to their own stream, and do not count as a first-time chatter', async () => {
    const xadd = vi.fn(async () => '1-0');
    const sadd = vi.fn(async () => 1);
    const redis = { xadd, sadd, expire: vi.fn() } as unknown as Redis;
    await publishEvent(redis, { ...draft, data: { ...draft.data }, channel });
    expect(xadd.mock.calls[0]).toEqual(expect.arrayContaining([GUEST_EVENTS_STREAM, 'MINID']));
    expect(xadd.mock.calls[0]).not.toContain(STREAM_EVENTS_STREAM);
    expect(sadd).not.toHaveBeenCalled();
  });

  // Every reader of the normal stream (core, overlays, ai, tts) uses this loop, so this one test
  // stands for alerts, points, goals, counters and the AI.
  it.each([
    [STREAM_EVENTS_STREAM, ['own']],
    [GUEST_EVENTS_STREAM, ['guest', 'own']],
  ])('read from %s: the handler sees %j', async (stream, expected) => {
    const make = (id: string, extra: Partial<StreamEvent>) => ({
      ...draft,
      id,
      timestamp: '',
      ...extra,
    });
    const entries = [make('guest', { channel }), make('own', {})];
    let sent = false;
    const seen: string[] = [];
    const xack = vi.fn(async () => 1);
    const redis = {
      xgroup: vi.fn(async () => 'OK'),
      xinfo: vi.fn(async () => []),
      set: vi.fn(async () => 'OK'),
      xack,
      xreadgroup: vi.fn(async () => {
        if (sent) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return null;
        }
        sent = true;
        return [[stream, entries.map((e) => [`${e.id}-0`, ['data', JSON.stringify(e)]])]];
      }),
    } as unknown as Redis;
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const group = consumeEventsGroup({
      redis,
      stream,
      groupName: 'g',
      consumerName: 'c',
      logger,
      onEvent: async (event) => {
        seen.push(event.id);
      },
    });
    await vi.waitFor(() => expect(xack).toHaveBeenCalledTimes(2));
    group.stop();
    await group.done;
    expect(seen).toEqual(expected);
  });
});
