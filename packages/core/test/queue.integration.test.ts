/**
 * Real-Postgres integration tests for the game-queue repo (packages/core/src/repo/queue.ts).
 * Uses the same Testcontainers harness as loyalty.integration.test.ts — see that file's top
 * comment for why concurrency-sensitive repo functions need a real Postgres instance rather than
 * a mock.
 *
 * Includes regression coverage for M4 (double-pop, fixed via FOR UPDATE SKIP LOCKED) and the
 * joinQueue half of M5 (max-size race, fixed via a blocking Postgres advisory lock) — both
 * documented in docs/ENGINEERING-REVIEW-2026-08-07.md. These tests assert the FIXED behavior
 * (no double-pop, no maxSize overshoot under concurrent load) so a future regression back to
 * either race gets caught here.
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

    // M5 fix verification: joinQueue's maxSize check used to be a plain SELECT COUNT inside the
    // transaction with nothing serializing concurrent callers, so two concurrent joins could both
    // read "queue not yet full" before either committed. A blocking advisory lock
    // (JOIN_QUEUE_LOCK_KEY) now serializes every joinQueue call, so the queue can never exceed
    // maxSize no matter how many concurrent joiners race.
    it('[M5, fixed] concurrent joins never overshoot maxSize', async () => {
      await updateQueueConfig(testDb.db, { maxSize: 1 });
      const attempts = 10;
      const results = await Promise.all(
        Array.from({ length: attempts }, (_, i) =>
          joinQueue(testDb.db, { platform: PLATFORM, userId: `u${i}`, username: `user${i}` }),
        ),
      );
      const successCount = results.filter((r) => r.ok).length;
      const queueSize = (await listQueue(testDb.db)).length;
      expect(successCount).toBe(1);
      expect(queueSize).toBe(1);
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

    // M4 fix verification: popNextInQueue used to SELECT ... LIMIT 1 then DELETE WHERE id, with
    // no row lock between the two — two concurrent pops could both SELECT the same "oldest" row
    // before either DELETEd it, handing the same viewer to two separate "bring in next" calls.
    // Now `FOR UPDATE SKIP LOCKED` on the select makes a second concurrent transaction skip the
    // first's already-locked row and select the next one instead (or null if there isn't one).
    it('[M4, fixed] concurrent pops never return the same entry twice', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u2', username: 'bob' });
      const [a, b] = await Promise.all([popNextInQueue(testDb.db), popNextInQueue(testDb.db)]);
      const poppedIds = [a?.userId, b?.userId].sort();
      expect(poppedIds).toEqual(['u1', 'u2']);
      expect(await listQueue(testDb.db)).toHaveLength(0);
    });

    it('[M4, fixed] a concurrent pop against a single-entry queue returns it exactly once', async () => {
      await joinQueue(testDb.db, { platform: PLATFORM, userId: 'u1', username: 'alice' });
      const [a, b] = await Promise.all([popNextInQueue(testDb.db), popNextInQueue(testDb.db)]);
      const results = [a, b];
      expect(results.filter((r) => r?.userId === 'u1')).toHaveLength(1);
      expect(results.filter((r) => r === null)).toHaveLength(1);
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
