import { describe, expect, it, vi } from 'vitest';
import { markChatterSeen, resetFirstTimeChatters } from './first-time-chatters.js';

/** Minimal fake Redis — just the two commands this module calls, backed by a real Set so
 * SADD/DEL semantics are exercised for real rather than trivially mocked to always return a
 * fixed value. */
function fakeRedisWithSet() {
  const store = new Set<string>();
  return {
    sadd: vi.fn(async (_key: string, member: string) => {
      if (store.has(member)) return 0;
      store.add(member);
      return 1;
    }),
    del: vi.fn(async (_key: string) => {
      const had = store.size;
      store.clear();
      return had;
    }),
  };
}

describe('markChatterSeen', () => {
  it('returns true the first time a (platform, userId) pair is seen', async () => {
    const redis = fakeRedisWithSet();
    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(true);
  });

  it('returns false on every subsequent call for the same (platform, userId) pair', async () => {
    const redis = fakeRedisWithSet();
    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(true);
    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(false);
    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(false);
  });

  it('treats the same userId on different platforms as distinct chatters', async () => {
    const redis = fakeRedisWithSet();
    await expect(markChatterSeen(redis as never, 'twitch', '123')).resolves.toBe(true);
    await expect(markChatterSeen(redis as never, 'youtube', '123')).resolves.toBe(true);
  });

  it('calls SADD against the shared streamtool:seen-chatters key', async () => {
    const redis = fakeRedisWithSet();
    await markChatterSeen(redis as never, 'tiktok', 'abc');
    expect(redis.sadd).toHaveBeenCalledWith('streamtool:seen-chatters', 'tiktok:abc');
  });
});

describe('resetFirstTimeChatters', () => {
  it('clears the set, so a previously-seen chatter counts as first again', async () => {
    const redis = fakeRedisWithSet();
    await markChatterSeen(redis as never, 'twitch', 'u1');
    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(false);

    await resetFirstTimeChatters(redis as never);

    await expect(markChatterSeen(redis as never, 'twitch', 'u1')).resolves.toBe(true);
  });

  it('calls DEL against the shared streamtool:seen-chatters key', async () => {
    const redis = fakeRedisWithSet();
    await resetFirstTimeChatters(redis as never);
    expect(redis.del).toHaveBeenCalledWith('streamtool:seen-chatters');
  });
});
