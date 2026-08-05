/**
 * Real-Postgres integration tests for the game-queue repo (packages/core/src/repo/queue.ts).
 * Uses the same Testcontainers harness as loyalty.integration.test.ts — see that file's top
 * comment for why concurrency-sensitive repo functions need a real Postgres instance rather than
 * a mock.
 *
 * Includes a live reproduction of M4 (double-pop) and the joinQueue half of M5 (max-size race),
 * both already documented in docs/ENGINEERING-REVIEW-2026-08-07.md as known, not-yet-fixed
 * findings — these tests intentionally assert the CURRENT (buggy) behavior so a future fix is
 * forced to touch this file (turn the `it.failing`/documented-bug tests around) rather than
 * silently regressing back to it unnoticed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  clearQueue,
  getQueueConfig,
  getQueuePosition,
  joinQueue,
  leaveQueue,
  listQueue,
  popNextInQueue,
  removeFromQueue,
  updateQueueConfig,
} from '../src/repo/queue.js';

const PLATFORM = 'twitch';

describe('queue repo (real Postgres via Testcontainers)', () => {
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

  describe('getQueueConfig / updateQueueConfig', () => {
    it('creates the singleton config row on first read with a default maxSize', async () => {
      const config = await getQueueConfig(testDb.db);
      expect(config.id).toBe(1);
      expect(config.maxSize).toBeGreaterThan(0);
    });

    it('returns the same row on repeated reads (does not duplicate)', async () => {
      const first = await getQueueConfig(testDb.db);
      const second = await getQueueConfig(testDb.db);
      expect(second.id).toBe(first.id);
    });

    it('persists a maxSize update', async () => {
      await updateQueueConfig(testDb.db, { maxSize: 5 });
      const config = await getQueueConfig(testDb.db);
      expect(config.maxSize).toBe(5);
    });

    it('survives two concurrent first-reads racing to create the config row', async () => {
      // Regression coverage for the onConflictDoNothing race-safety this file's own comment
      // describes — a real concurrency scenario (chat join landing the same moment as a
      // dashboard load), not just a single-caller sanity check.
      const [a, b] = await Promise.all([getQueueConfig(testDb.db), getQueueConfig(testDb.db)]);
      expect(a.id).toBe(1);
      expect(b.id).toBe(1);
    });
  });

  describe('joinQueue / listQueue / getQueuePosition', () => {
    it('adds an entry and reports its 1-indexed position', async () => {
      const result = await joinQueue(testDb.db, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
      });
      expect(result).toEqual({ ok: true, position: 1 });
      expect(await getQueuePosition(testDb.db, PLATFORM, 'u1')).toBe(1);
    });

    it('orders entries FIFO by join time', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u2', username: 'bob' });
      const queue = await listQueue(testDb.db);
      expect(queue.map((e) => e.userId)).toEqual(['u1', 'u2']);
    });

    it('rejects a duplicate join from the same platform+userId', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      const result = await joinQueue(testDb.db, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
      });
      expect(result).toEqual({ ok: false, error: 'already-queued' });
    });

    it('rejects joining once the queue is at maxSize', async () => {
      await updateQueueConfig(testDb.db, { maxSize: 1 });
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      const result = await joinQueue(testDb.db, {
        platform: PLATFORM,
        userId: 'u2',
        username: 'bob',
      });
      expect(result).toEqual({ ok: false, error: 'full' });
    });

    it('returns null position for someone not in the queue', async () => {
      expect(await getQueuePosition(testDb.db, PLATFORM, 'nobody')).toBeNull();
    });

    // --- M5 (documented, not yet fixed): joinQueue's maxSize check is a plain SELECT COUNT
    // inside the transaction, not a conditional INSERT — under Postgres's default READ COMMITTED
    // isolation, two concurrent joins can both read "queue not yet full" before either commits,
    // letting the queue exceed maxSize. This test documents that CURRENT behavior so a future
    // fix (e.g. re-checking size with a row lock, or a DB-level CHECK/trigger) has a test to
    // flip from `toBeGreaterThan(cap)` back down to `toBeLessThanOrEqual(cap)`.
    it('[M5, documented known bug] concurrent joins can overshoot maxSize', async () => {
      await updateQueueConfig(testDb.db, { maxSize: 1 });
      // A single pair of concurrent calls doesn't reliably land inside the race window (the
      // check-then-insert gap here is narrower than loyalty.ts's SELECT-then-UPDATE race), so
      // this fires a wider burst — more concurrent attempts increases the odds of catching the
      // overlap deterministically rather than depending on exact scheduling luck.
      const attempts = 10;
      const results = await Promise.all(
        Array.from({ length: attempts }, (_, i) =>
          joinQueue(testDb.db, { platform: PLATFORM, userId: `u${i}`, username: `user${i}` }),
        ),
      );
      const successCount = results.filter((r) => r.ok).length;
      const queueSize = (await listQueue(testDb.db)).length;
      // NOTE: this asserts the bug is still present — with maxSize=1, a race-safe implementation
      // would allow exactly 1 success no matter how many concurrent joiners there are. If this
      // starts failing because successCount/queueSize dropped to 1, that means M5 has been
      // fixed; update this test to assert the correct (capped-at-1) behavior instead of
      // reverting the fix.
      expect(successCount).toBeGreaterThan(1);
      expect(queueSize).toBeGreaterThan(1);
    });
  });

  describe('leaveQueue / removeFromQueue', () => {
    it("removes the caller's own entry", async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      expect(await leaveQueue(testDb.db, PLATFORM, 'u1')).toBe(true);
      expect(await listQueue(testDb.db)).toHaveLength(0);
    });

    it('returns false when leaving a queue the user is not in', async () => {
      expect(await leaveQueue(testDb.db, PLATFORM, 'ghost')).toBe(false);
    });

    it('removes by username case-insensitively, across platforms', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'AliceCodes' });
      const removed = await removeFromQueue(testDb.db, 'alicecodes');
      expect(removed).toHaveLength(1);
      expect(await listQueue(testDb.db)).toHaveLength(0);
    });
  });

  describe('popNextInQueue', () => {
    it('returns null when the queue is empty', async () => {
      expect(await popNextInQueue(testDb.db)).toBeNull();
    });

    it('dequeues the oldest (first-joined) entry', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u2', username: 'bob' });
      const popped = await popNextInQueue(testDb.db);
      expect(popped?.userId).toBe('u1');
      expect((await listQueue(testDb.db)).map((e) => e.userId)).toEqual(['u2']);
    });

    // --- M4 (documented, not yet fixed): popNextInQueue does SELECT ... LIMIT 1 then
    // DELETE WHERE id, with no row lock (no `FOR UPDATE SKIP LOCKED`) between the two — two
    // concurrent pops can both SELECT the same "oldest" row before either DELETEs it, handing
    // the same viewer to two separate "bring in next" calls. This test documents that CURRENT
    // behavior; once fixed (e.g. `DELETE ... WHERE id = (SELECT id ... FOR UPDATE SKIP LOCKED)
    // RETURNING *`), flip this assertion to require the two pops return DIFFERENT entries.
    it('[M4, documented known bug] concurrent pops can return the same entry twice', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      const [a, b] = await Promise.all([popNextInQueue(testDb.db), popNextInQueue(testDb.db)]);
      // NOTE: this asserts the bug is still present. If this starts failing because a and b
      // differ (one is null), that means M4 has been fixed — update this test to assert exactly
      // one of the two returns the entry and the other returns null.
      expect(a?.userId).toBe('u1');
      expect(b?.userId).toBe('u1');
    });
  });

  describe('clearQueue', () => {
    it('wipes every entry but preserves the config row', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u2', username: 'bob' });
      const removedCount = await clearQueue(testDb.db);
      expect(removedCount).toBe(2);
      expect(await listQueue(testDb.db)).toHaveLength(0);
      expect((await getQueueConfig(testDb.db)).id).toBe(1);
    });
  });
});
