import { describe, expect, it, vi } from 'vitest';
import {
  clearVotekick,
  createDuelChallenge,
  recordVotekickVote,
  takeDuelChallenge,
} from './game-state.js';

/** Minimal fake Redis backed by real Maps/Sets so SET NX / GET / DEL / SADD / EXPIRE / SCARD
 * semantics are exercised for real, not trivially mocked to a fixed return value. TTLs are
 * tracked but never actually expire anything in these tests — expiry is Redis's own job, not
 * this module's; tests only need to confirm the right commands/args are issued. */
function fakeRedis() {
  const strings = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    set: vi.fn(
      async (
        key: string,
        value: string,
        _ex: 'EX',
        _seconds: number,
        nx?: 'NX',
      ): Promise<'OK' | null> => {
        if (nx === 'NX' && strings.has(key)) return null;
        strings.set(key, value);
        return 'OK';
      },
    ),
    get: vi.fn(async (key: string) => strings.get(key) ?? null),
    del: vi.fn(async (key: string) => {
      const had = strings.delete(key) || sets.delete(key);
      return had ? 1 : 0;
    }),
    sadd: vi.fn(async (key: string, member: string) => {
      const set = sets.get(key) ?? new Set<string>();
      const isNew = !set.has(member);
      set.add(member);
      sets.set(key, set);
      return isNew ? 1 : 0;
    }),
    expire: vi.fn(async (_key: string, _seconds: number) => 1),
    scard: vi.fn(async (key: string) => sets.get(key)?.size ?? 0),
  };
}

describe('createDuelChallenge / takeDuelChallenge', () => {
  it('creates a challenge that can be taken exactly once', async () => {
    const redis = fakeRedis();
    const created = await createDuelChallenge(redis as never, 'twitch', 'target-1', {
      challengerId: 'u1',
      challengerUsername: 'challenger',
      amount: 100,
    });
    expect(created).toBe(true);

    const taken = await takeDuelChallenge(redis as never, 'twitch', 'target-1');
    expect(taken).toEqual({ challengerId: 'u1', challengerUsername: 'challenger', amount: 100 });

    // Consumed — a second take gets nothing, same challenge can't resolve twice.
    await expect(takeDuelChallenge(redis as never, 'twitch', 'target-1')).resolves.toBeNull();
  });

  it('refuses a second challenge against a target that already has one pending', async () => {
    const redis = fakeRedis();
    await createDuelChallenge(redis as never, 'twitch', 'target-1', {
      challengerId: 'u1',
      challengerUsername: 'first-challenger',
      amount: 100,
    });
    const second = await createDuelChallenge(redis as never, 'twitch', 'target-1', {
      challengerId: 'u2',
      challengerUsername: 'second-challenger',
      amount: 999,
    });
    expect(second).toBe(false);

    // The original challenge (amount 100, not 999) is still the one that resolves — confirms
    // the second attempt didn't silently overwrite it.
    const taken = await takeDuelChallenge(redis as never, 'twitch', 'target-1');
    expect(taken?.amount).toBe(100);
  });

  it('returns null for a target with no pending challenge', async () => {
    const redis = fakeRedis();
    await expect(takeDuelChallenge(redis as never, 'twitch', 'nobody')).resolves.toBeNull();
  });

  it('treats the same targetId on different platforms as distinct', async () => {
    const redis = fakeRedis();
    await createDuelChallenge(redis as never, 'twitch', 'target-1', {
      challengerId: 'u1',
      challengerUsername: 'a',
      amount: 50,
    });
    await expect(takeDuelChallenge(redis as never, 'youtube', 'target-1')).resolves.toBeNull();
    await expect(takeDuelChallenge(redis as never, 'twitch', 'target-1')).resolves.not.toBeNull();
  });
});

describe('recordVotekickVote / clearVotekick', () => {
  it('returns an incrementing count as distinct voters vote', async () => {
    const redis = fakeRedis();
    await expect(
      recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60),
    ).resolves.toBe(1);
    await expect(
      recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-2', 60),
    ).resolves.toBe(2);
    await expect(
      recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-3', 60),
    ).resolves.toBe(3);
  });

  it('does not double-count a repeat vote from the same voter', async () => {
    const redis = fakeRedis();
    await recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60);
    await expect(
      recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60),
    ).resolves.toBe(1);
  });

  it('refreshes the TTL on every vote, not just the first', async () => {
    const redis = fakeRedis();
    await recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60);
    await recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-2', 60);
    expect(redis.expire).toHaveBeenCalledTimes(2);
  });

  it('clearVotekick resets the count back to zero for a fresh vote', async () => {
    const redis = fakeRedis();
    await recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60);
    await clearVotekick(redis as never, 'twitch', 'target-1');
    await expect(
      recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-2', 60),
    ).resolves.toBe(1);
  });

  it('treats the same targetId on different platforms as distinct votekicks', async () => {
    const redis = fakeRedis();
    await recordVotekickVote(redis as never, 'twitch', 'target-1', 'voter-1', 60);
    await expect(
      recordVotekickVote(redis as never, 'youtube', 'target-1', 'voter-1', 60),
    ).resolves.toBe(1);
  });
});
