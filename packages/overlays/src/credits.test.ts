import type { Database } from '@streamtool/db';
import { describe, expect, it, vi } from 'vitest';
import { getCreditsConfig, getCreditsSnapshot, updateCreditsConfig } from './credits.js';

/**
 * Builds a fake Database whose `.select()` chain resolves to `results[callIndex]` in call order —
 * good enough here since getCreditsConfig/getCreditsSnapshot always issue their selects in a
 * fixed, known sequence (config row, then top-points, then most-recent-session, then
 * top-chatters/recent-supporters if a session exists). Chain methods (.from/.where/.orderBy/
 * .groupBy/.limit) are all no-ops that return the same chain object except the final one in each
 * real call site, which is whatever's `await`ed — returning a real Promise (rather than a
 * hand-rolled `{ then }` thenable) with the chain methods attached directly to it means `await`
 * works exactly like awaiting any other promise, at whichever point in the chain the real code
 * stops.
 */
function fakeDb(results: unknown[]) {
  let callIndex = 0;
  function chain(value: unknown): unknown {
    const promise = Promise.resolve(value) as Promise<unknown> & Record<string, unknown>;
    promise.from = () => chain(value);
    promise.where = () => chain(value);
    promise.orderBy = () => chain(value);
    promise.groupBy = () => chain(value);
    promise.limit = () => chain(value);
    return promise;
  }
  // Each top-level select() call consumes the next queued result, regardless of how many
  // chain methods (.from/.where/.orderBy/...) the real call site happens to add on before the
  // result is actually awaited — the exact chain length varies per call site in credits.ts (some
  // end at .where, some at .limit), so incrementing per-select() here (not per-method) is what
  // keeps this aligned with "one fakeDb() result per real select() in the source, in order."
  const select = vi.fn(() => chain(results[callIndex++]));
  const insert = vi.fn(() => ({
    values: () => ({ onConflictDoNothing: () => Promise.resolve() }),
  }));
  const update = vi.fn(() => ({
    set: () => ({
      where: () => ({ returning: () => Promise.resolve([results[callIndex++]]) }),
    }),
  }));
  return { select, insert, update } as unknown as Database;
}

describe('getCreditsConfig', () => {
  it('returns the existing config row when one is present', async () => {
    const config = {
      id: 1,
      topPointsCount: 5,
      topChattersCount: 5,
      recentSupportersCount: 5,
      scrollSpeedPxPerSec: 20,
    };
    const db = fakeDb([[config]]);
    expect(await getCreditsConfig(db)).toEqual(config);
  });

  it('creates and returns the default row on first read (no row exists yet)', async () => {
    const created = {
      id: 1,
      topPointsCount: 10,
      topChattersCount: 10,
      recentSupportersCount: 15,
      scrollSpeedPxPerSec: 40,
    };
    // First select finds nothing, insert races/no-ops, second select returns the default row.
    const db = fakeDb([[], [created]]);
    expect(await getCreditsConfig(db)).toEqual(created);
  });
});

describe('updateCreditsConfig', () => {
  it('ensures the row exists then applies the patch', async () => {
    const existing = {
      id: 1,
      topPointsCount: 10,
      topChattersCount: 10,
      recentSupportersCount: 15,
      scrollSpeedPxPerSec: 40,
    };
    const updated = { ...existing, scrollSpeedPxPerSec: 80 };
    const db = fakeDb([[existing], updated]);
    const result = await updateCreditsConfig(db, { scrollSpeedPxPerSec: 80 });
    expect(result).toEqual(updated);
  });
});

describe('getCreditsSnapshot', () => {
  it('returns an all-time points leaderboard with empty session sections when no session exists', async () => {
    const config = {
      id: 1,
      topPointsCount: 10,
      topChattersCount: 10,
      recentSupportersCount: 15,
      scrollSpeedPxPerSec: 40,
    };
    const topPoints = [{ platform: 'twitch', username: 'alice', balance: 500 }];
    // config row, top-points rows, most-recent-session lookup (empty — no session ever)
    const db = fakeDb([[config], topPoints, []]);

    const snapshot = await getCreditsSnapshot(db);

    expect(snapshot.config).toEqual(config);
    expect(snapshot.topPoints).toEqual(topPoints);
    expect(snapshot.session).toBeNull();
    expect(snapshot.topChatters).toEqual([]);
    expect(snapshot.recentSupporters).toEqual([]);
  });

  it('includes per-session top-chatters and recent-supporters when a session exists', async () => {
    const config = {
      id: 1,
      topPointsCount: 10,
      topChattersCount: 10,
      recentSupportersCount: 15,
      scrollSpeedPxPerSec: 40,
    };
    const topPoints = [{ platform: 'twitch', username: 'alice', balance: 500 }];
    const session = { id: 42, platform: 'twitch', startedAt: new Date('2026-08-07T00:00:00Z') };
    const topChatters = [{ username: 'bob', messageCount: 12 }];
    const supporterRows = [
      {
        type: 'subscribe',
        platform: 'twitch',
        username: 'carol',
        data: { tier: '1000' },
        createdAt: new Date('2026-08-07T01:00:00Z'),
      },
    ];
    const db = fakeDb([[config], topPoints, [session], topChatters, supporterRows]);

    const snapshot = await getCreditsSnapshot(db);

    expect(snapshot.session).toEqual({
      platform: 'twitch',
      startedAt: session.startedAt.toISOString(),
    });
    expect(snapshot.topChatters).toEqual(topChatters);
    expect(snapshot.recentSupporters).toEqual([
      {
        type: 'subscribe',
        platform: 'twitch',
        username: 'carol',
        data: { tier: '1000' },
        createdAt: supporterRows[0].createdAt.toISOString(),
      },
    ]);
  });
});
