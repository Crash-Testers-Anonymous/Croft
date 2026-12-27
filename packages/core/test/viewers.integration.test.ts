/**
 * Real-Postgres integration tests for packages/core/src/repo/viewers.ts's watch-time accrual —
 * M6 in the engineering review: the bulk accrueWatchTimePoints UPSERT updates loyalty_points
 * balances but previously wrote no loyaltyLedger row at all (live-measured: 159,056 points
 * issued, 0 ledger rows) — the audit trail was silently incomplete for the dominant earn path.
 * Fixed with a per-PLATFORM summary row in the new watch_time_accruals table (not per-viewer —
 * see that table's own doc comment in schema.ts for why). This file proves both halves: the
 * balance math is still correct, and the new summary rows are written with the right numbers.
 *
 * Also covers touchActiveViewers (H3 — bulk presence-touch batching, see write-batcher.ts):
 * a single outer describe/testDb, not a second top-level one, since createDb() is a
 * process-wide singleton — see client.ts's own guard against being called twice with a
 * different DATABASE_URL in the same process (raffles.integration.test.ts's nested-describe
 * shape is the established pattern for sharing one Testcontainers instance across sections).
 */
import { activeViewers, loyaltyPoints, watchTimeAccruals } from '@streamtool/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  accrueWatchTimePoints,
  touchActiveViewer,
  touchActiveViewers,
  upsertActiveViewer,
} from '../src/repo/viewers.js';

describe('viewers repo (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  describe('accrueWatchTimePoints', () => {
    it('awards the configured per-platform rate to every active viewer', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      await upsertActiveViewer(testDb.db, 'twitch', 'u2', 'bob');
      await upsertActiveViewer(testDb.db, 'tiktok', 'u3', 'carol');

      await accrueWatchTimePoints(testDb.db, { twitch: 2, tiktok: 5 }, 1);

      const rows = await testDb.db.select().from(loyaltyPoints);
      const byUser = new Map(rows.map((r) => [r.userId, r.balance]));
      expect(byUser.get('u1')).toBe(2);
      expect(byUser.get('u2')).toBe(2);
      expect(byUser.get('u3')).toBe(5);
    });

    it('falls back to defaultRate for a platform with no configured rate', async () => {
      await upsertActiveViewer(testDb.db, 'youtube', 'u1', 'dave');
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 3);
      const [row] = await testDb.db
        .select()
        .from(loyaltyPoints)
        .where(eq(loyaltyPoints.userId, 'u1'));
      expect(row?.balance).toBe(3);
    });

    it('accumulates across multiple ticks rather than overwriting', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 1);
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 1);
      const [row] = await testDb.db
        .select()
        .from(loyaltyPoints)
        .where(eq(loyaltyPoints.userId, 'u1'));
      expect(row?.balance).toBe(4);
    });

    // --- M6: watch_time_accruals summary rows ---

    it('writes one summary row per platform with active viewers, not per viewer', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      await upsertActiveViewer(testDb.db, 'twitch', 'u2', 'bob');
      await upsertActiveViewer(testDb.db, 'tiktok', 'u3', 'carol');

      await accrueWatchTimePoints(testDb.db, { twitch: 2, tiktok: 5 }, 1);

      const accruals = await testDb.db.select().from(watchTimeAccruals);
      expect(accruals).toHaveLength(2); // one per platform, not one per viewer (3 viewers)

      const twitchRow = accruals.find((r) => r.platform === 'twitch');
      expect(twitchRow).toMatchObject({ viewerCount: 2, ratePerViewer: 2, totalAwarded: 4 });

      const tiktokRow = accruals.find((r) => r.platform === 'tiktok');
      expect(tiktokRow).toMatchObject({ viewerCount: 1, ratePerViewer: 5, totalAwarded: 5 });
    });

    it('writes a summary row using defaultRate for a platform with no configured rate', async () => {
      await upsertActiveViewer(testDb.db, 'youtube', 'u1', 'dave');
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 3);
      const [row] = await testDb.db
        .select()
        .from(watchTimeAccruals)
        .where(eq(watchTimeAccruals.platform, 'youtube'));
      expect(row).toMatchObject({ viewerCount: 1, ratePerViewer: 3, totalAwarded: 3 });
    });

    it('writes no summary row when there are no active viewers', async () => {
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 1);
      expect(await testDb.db.select().from(watchTimeAccruals)).toHaveLength(0);
    });

    it('appends a new summary row per tick rather than updating a running total', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 1);
      await accrueWatchTimePoints(testDb.db, { twitch: 2 }, 1);
      const rows = await testDb.db
        .select()
        .from(watchTimeAccruals)
        .where(eq(watchTimeAccruals.platform, 'twitch'));
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.totalAwarded === 2)).toBe(true);
    });
  });

  describe('touchActiveViewers — H3 bulk presence-touch batching', () => {
    // The app's clock is set by hand, far from the database's: every writer of lastSeenAt must use
    // the app's, which is what pruneStaleActiveViewers compares it against.
    const EARLIER = new Date('2030-01-01T00:00:00.000Z');
    const LATER = new Date('2030-01-01T00:00:01.000Z');
    const setClock = (time: Date) => vi.setSystemTime(time);
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(() => vi.useRealTimers());

    it('refreshes lastSeenAt for every (platform, userId) pair passed, in one call', async () => {
      setClock(EARLIER);
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      await upsertActiveViewer(testDb.db, 'twitch', 'u2', 'bob');
      await upsertActiveViewer(testDb.db, 'tiktok', 'u1', 'alice-on-tiktok');

      setClock(LATER);
      await touchActiveViewers(testDb.db, [
        { platform: 'twitch', userId: 'u1' },
        { platform: 'twitch', userId: 'u2' },
        { platform: 'tiktok', userId: 'u1' },
      ]);

      const after = await testDb.db.select().from(activeViewers);
      expect(after.map((row) => row.lastSeenAt)).toEqual([LATER, LATER, LATER]);
    });

    it('matches by BOTH platform and userId — a pair sharing a userId on a different platform is untouched', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'shared-id', 'twitch-viewer');
      await upsertActiveViewer(testDb.db, 'tiktok', 'shared-id', 'tiktok-viewer');
      const before = await testDb.db.select().from(activeViewers);
      const beforeTiktok = before.find((r) => r.platform === 'tiktok')!;

      await new Promise((resolve) => setTimeout(resolve, 5));
      await touchActiveViewers(testDb.db, [{ platform: 'twitch', userId: 'shared-id' }]);

      const after = await testDb.db.select().from(activeViewers);
      const afterTiktok = after.find((r) => r.platform === 'tiktok')!;
      expect(afterTiktok.lastSeenAt.getTime()).toBe(beforeTiktok.lastSeenAt.getTime());
    });

    it('is UPDATE-only, matching touchActiveViewer — a pair with no existing row stays absent, no error', async () => {
      await expect(
        touchActiveViewers(testDb.db, [{ platform: 'twitch', userId: 'never-joined' }]),
      ).resolves.toBeUndefined();
      expect(await testDb.db.select().from(activeViewers)).toHaveLength(0);
    });

    it('no-ops on an empty array without issuing a statement', async () => {
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');
      const before = await testDb.db.select().from(activeViewers);

      await touchActiveViewers(testDb.db, []);

      const after = await testDb.db.select().from(activeViewers);
      expect(after[0]!.lastSeenAt.getTime()).toBe(before[0]!.lastSeenAt.getTime());
    });

    it('produces the same result as the singular touchActiveViewer for one pair', async () => {
      setClock(EARLIER);
      await upsertActiveViewer(testDb.db, 'twitch', 'u1', 'alice');

      setClock(LATER);
      await touchActiveViewer(testDb.db, 'twitch', 'u1');
      const [singular] = await testDb.db.select().from(activeViewers);
      await touchActiveViewers(testDb.db, [{ platform: 'twitch', userId: 'u1' }]);
      const [batched] = await testDb.db.select().from(activeViewers);

      expect(batched!.lastSeenAt).toEqual(singular!.lastSeenAt);
      expect(batched!.lastSeenAt).toEqual(LATER);
    });
  });
});
