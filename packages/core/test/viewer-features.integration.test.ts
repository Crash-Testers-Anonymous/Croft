/** Check-in money, once-per-stream, lurk, walk-on, rank and month queries against real Postgres. */
import {
  actions,
  getMonthLeaders,
  getViewerStanding,
  saveViewerSettings,
  streamSessions,
  viewerWalkons,
} from '@streamtool/db';
import { isNull } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import { adjustLoyaltyBalance, getLoyaltyBalance } from '../src/repo/loyalty.js';
import { accrueWatchTimePoints, upsertActiveViewer } from '../src/repo/viewers.js';
import { checkIn } from '../src/viewer/checkin.js';
import { endLurk, listLurkers, startLurk } from '../src/viewer/lurk.js';
import { claimWalkon, findWalkon } from '../src/viewer/walkon.js';

const MILESTONES = [{ streak: 3, bonus: 100 }];
const HOUR = 3_600_000;

describe('viewer features (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;
  let seeded: Array<{ name: string; enabled: boolean }>;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    seeded = await testDb.db.select({ name: actions.name, enabled: actions.enabled }).from(actions);
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  const stream = (platform: string, startedAt: Date, endedAt: Date | null = null) =>
    testDb.db
      .insert(streamSessions)
      // Test dates are in the future, so "last seen" has to be too.
      .values({ platform, startedAt, endedAt, lastSeenAt: new Date('2027-04-01T00:00:00Z') });
  const day = (d: number, h = 0) => new Date(Date.UTC(2027, 2, d, 18 + h));
  const claim = (now: Date, user = 'u1') =>
    checkIn(testDb.db, 'twitch', user, 'alice', MILESTONES, now);

  it('seeds every viewer action disabled', () => {
    for (const name of [
      '!checkin',
      'Check-in channel point reward',
      '!lurk',
      'Lurker welcome back',
      '!rank',
      'Walk-on for regulars',
    ]) {
      expect(seeded.find((a) => a.name === name)).toEqual({ name, enabled: false });
    }
  });

  it('refuses a check-in while offline', async () => {
    await stream('twitch', day(1), day(1, 2));
    expect(await claim(day(2))).toEqual({ status: 'offline' });
  });

  it('builds a streak across streams and resets after a missed one', async () => {
    const run = async (d: number, attend: boolean) => {
      await stream('twitch', day(d));
      const result = attend ? await claim(day(d, 1)) : null;
      await testDb.db
        .update(streamSessions)
        .set({ endedAt: day(d, 2) })
        .where(isNull(streamSessions.endedAt));
      return result;
    };
    expect(await run(1, true)).toMatchObject({ streak: 1, bonus: 0 });
    expect(await run(8, true)).toMatchObject({ streak: 2, bonus: 0 });
    expect(await run(9, true)).toMatchObject({ streak: 3, bonus: 100 });
    await run(10, false);
    expect(await run(11, true)).toMatchObject({ streak: 1, best: 3, total: 4 });
    expect(await getLoyaltyBalance(testDb.db, 'twitch', 'u1')).toBe(100);
  });

  it('counts two platforms in one stream once, also under concurrent claims', async () => {
    await stream('twitch', day(1));
    await stream('youtube', day(1, 0.1));
    const results = await Promise.all(Array.from({ length: 8 }, () => claim(day(1, 1))));
    expect(results.filter((r) => r.status === 'checked-in')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'already')).toHaveLength(7);
  });

  it('pays a concurrent milestone check-in exactly once', async () => {
    await stream('twitch', day(1));
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        checkIn(testDb.db, 'twitch', 'u2', 'bob', [{ streak: 1, bonus: 50 }], day(1, 1)),
      ),
    );
    expect(results.filter((r) => r.status === 'checked-in')).toHaveLength(1);
    expect(await getLoyaltyBalance(testDb.db, 'twitch', 'u2')).toBe(50);
  });

  it('ends a lurk only for a message sent after it began', async () => {
    const at = new Date('2027-03-01T18:00:00Z');
    await startLurk(testDb.db, {
      platform: 'twitch',
      userId: 'u1',
      username: 'alice',
      onScreen: true,
      at,
    });
    expect(await endLurk(testDb.db, 'twitch', 'u1', at)).toBeNull();
    expect(await listLurkers(testDb.db, at)).toHaveLength(1);
    expect(await endLurk(testDb.db, 'twitch', 'u1', new Date(at.getTime() + HOUR))).toBe(HOUR);
    expect(await listLurkers(testDb.db, at)).toHaveLength(0);
  });

  it('forgets a lurk from an earlier stream and never lists a hidden viewer', async () => {
    const at = new Date('2027-03-01T18:00:00Z');
    const lurker = { platform: 'twitch', username: 'x', at };
    await startLurk(testDb.db, { ...lurker, userId: 'old', onScreen: true });
    await startLurk(testDb.db, { ...lurker, userId: 'bot', onScreen: false });
    expect(await listLurkers(testDb.db, at)).toHaveLength(1);
    expect(
      await endLurk(testDb.db, 'twitch', 'old', new Date(at.getTime() + 13 * HOUR)),
    ).toBeNull();
  });

  it('plays a walk-on once per stream, and again next stream', async () => {
    const [row] = await testDb.db
      .insert(viewerWalkons)
      .values({ platform: 'twitch', userId: 'u1', displayName: 'Alice' })
      .returning();
    expect((await findWalkon(testDb.db, 'twitch', 'u1'))?.id).toBe(row.id);
    expect(await findWalkon(testDb.db, 'youtube', 'u1')).toBeNull();
    expect(await claimWalkon(testDb.db, row.id, day(1))).toBeNull(); // offline
    await stream('twitch', day(1));
    expect(await claimWalkon(testDb.db, row.id, day(1, 1))).not.toBeNull();
    expect(await claimWalkon(testDb.db, row.id, day(1, 1))).toBeNull();
    await testDb.db.update(streamSessions).set({ endedAt: day(1, 2) });
    await stream('twitch', day(2));
    expect(await claimWalkon(testDb.db, row.id, day(2, 1))).not.toBeNull();
  });

  it('counts watched minutes and keeps spending from demoting', async () => {
    const db = testDb.db;
    await upsertActiveViewer(db, 'twitch', 'u1', 'alice');
    await accrueWatchTimePoints(db, {}, 10);
    await accrueWatchTimePoints(db, {}, 10);
    await adjustLoyaltyBalance(db, 'twitch', 'u1', 'alice', 100, 'checkin');
    await adjustLoyaltyBalance(db, 'twitch', 'u1', 'alice', -90, 'redeem');
    await adjustLoyaltyBalance(db, 'twitch', 'u1', 'alice', 40, 'gift-received');
    expect(await getViewerStanding(db, 'twitch', 'u1')).toEqual({ points: 120, minutes: 2 });
  });

  it('ranks the Pacific month without spending, gifts or hidden viewers', async () => {
    const db = testDb.db;
    await adjustLoyaltyBalance(db, 'twitch', 'u1', 'alice', 300, 'checkin');
    await adjustLoyaltyBalance(db, 'twitch', 'u1', 'alice', -250, 'redeem');
    await adjustLoyaltyBalance(db, 'twitch', 'u2', 'bob', 200, 'adjust');
    await adjustLoyaltyBalance(db, 'twitch', 'u3', 'nightbot', 900, 'adjust');
    await adjustLoyaltyBalance(db, 'twitch', 'u4', 'carol', 500, 'gift-received');
    await saveViewerSettings(db, { hiddenUsers: ['NightBot'] });
    const month = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    const leaders = await getMonthLeaders(db, month, 'points');
    expect(leaders.map((l) => [l.username, l.points])).toEqual([
      ['alice', 300],
      ['bob', 200],
    ]);
    expect(await getMonthLeaders(db, '2020-01', 'points')).toEqual([]);
  });
});
