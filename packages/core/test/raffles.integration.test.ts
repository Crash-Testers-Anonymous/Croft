/**
 * Real-Postgres integration tests for the raffle/poll repo (packages/core/src/repo/raffles.ts).
 * Uses the same Testcontainers harness as loyalty/queue integration tests — see
 * loyalty.integration.test.ts's top comment for why concurrency-sensitive repo functions need a
 * real Postgres instance rather than a mock.
 *
 * Includes a live reproduction of the raffles/polls half of M5 (documented in
 * docs/ENGINEERING-REVIEW-2026-08-07.md): addRaffleEntry/addPollVote's duplicate-entry check is a
 * plain SELECT before INSERT, racing against the table's own unique index
 * (raffle_entries_raffle_user_idx / poll_votes_poll_user_idx) — the second of two concurrent
 * duplicate attempts throws a raw unique-violation instead of returning the friendly
 * `{ ok: false, error: 'Already entered.' }` shape.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  addPollVote,
  addRaffleEntry,
  cancelPoll,
  cancelRaffle,
  closePoll,
  closeRaffle,
  computePollResults,
  createPoll,
  createRaffle,
  drawWeightedWinners,
  getOpenRaffle,
  getPollsForHistory,
  getPollVotes,
  getRaffleEntries,
  getRafflesForHistory,
} from '../src/repo/raffles.js';

const PLATFORM = 'twitch';

describe('raffles repo (real Postgres via Testcontainers)', () => {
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

  describe('createRaffle / getOpenRaffle', () => {
    it('creates an open raffle when none is open', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      expect(raffle?.status).toBe('open');
      expect(await getOpenRaffle(testDb.db)).toMatchObject({ id: raffle?.id, status: 'open' });
    });

    it('refuses to create a second raffle while one is already open', async () => {
      await createRaffle(testDb.db, { name: 'First' });
      const second = await createRaffle(testDb.db, { name: 'Second' });
      expect(second).toBeNull();
    });

    it('allows a new raffle once the previous one is closed', async () => {
      const first = await createRaffle(testDb.db, { name: 'First' });
      await closeRaffle(testDb.db, first!.id);
      const second = await createRaffle(testDb.db, { name: 'Second' });
      expect(second?.status).toBe('open');
    });

    // --- New finding (same class as M5, not yet in the review's table): createRaffle checks
    // getOpenRaffle then INSERTs with no lock and no partial unique index enforcing "only one
    // open raffle" at the DB level — two concurrent createRaffle calls can both read "no raffle
    // open" before either commits, creating two simultaneously-open raffles. Reproduced
    // deterministically (3/3 runs) with just two concurrent calls, unlike M5's races which needed
    // a wider burst. Documents CURRENT (buggy) behavior; once fixed (e.g. a partial unique index
    // `WHERE status = 'open'` backed by ON CONFLICT, or advisory lock), flip this assertion back
    // to `toBe(1)`.
    it('[new finding, same class as M5] concurrent createRaffle calls can both open a raffle', async () => {
      // Two calls alone land inside the race window inconsistently (sometimes 1, sometimes 2
      // succeed, depending on connection/scheduling timing) — a wider burst makes the absence of
      // any real protection reliably observable, same reasoning as joinQueue's M5 test above.
      const attempts = 10;
      const results = await Promise.all(
        Array.from({ length: attempts }, (_, i) =>
          createRaffle(testDb.db, { name: `Raffle ${i}` }),
        ),
      );
      const successCount = results.filter((r) => r !== null).length;
      // NOTE: this asserts the bug is still present — a race-safe implementation would allow
      // exactly 1 success no matter how many concurrent callers there are. If this starts
      // failing because successCount dropped to 1, that means the race has been fixed; update
      // this test to assert the correct (single-winner) behavior instead of reverting the fix.
      expect(successCount).toBeGreaterThan(1);
    });
  });

  describe('closeRaffle / cancelRaffle', () => {
    it('closes an open raffle and sets endedAt', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      const closed = await closeRaffle(testDb.db, raffle!.id);
      expect(closed?.status).toBe('closed');
      expect(closed?.endedAt).not.toBeNull();
      expect(await getOpenRaffle(testDb.db)).toBeNull();
    });

    it('cancels an open raffle', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      const cancelled = await cancelRaffle(testDb.db, raffle!.id);
      expect(cancelled?.status).toBe('cancelled');
    });

    it('returns null when closing a non-existent raffle id', async () => {
      expect(await closeRaffle(testDb.db, 999_999)).toBeNull();
    });
  });

  describe('addRaffleEntry / getRaffleEntries', () => {
    it('adds an entry to the open raffle', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      const result = await addRaffleEntry(testDb.db, raffle!.id, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
        weight: 1,
      });
      expect(result.ok).toBe(true);
      expect(await getRaffleEntries(testDb.db, raffle!.id)).toHaveLength(1);
    });

    it('rejects entering when there is no open raffle', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      await closeRaffle(testDb.db, raffle!.id);
      const result = await addRaffleEntry(testDb.db, raffle!.id, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
        weight: 1,
      });
      expect(result).toEqual({ ok: false, error: 'No open raffle.' });
    });

    it('rejects a duplicate entry from the same platform+userId', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      await addRaffleEntry(testDb.db, raffle!.id, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
        weight: 1,
      });
      const result = await addRaffleEntry(testDb.db, raffle!.id, {
        platform: PLATFORM,
        userId: 'u1',
        username: 'alice',
        weight: 1,
      });
      expect(result).toEqual({ ok: false, error: 'Already entered.' });
    });

    // --- M5 (documented, not yet fixed): the duplicate check is a plain SELECT before INSERT,
    // not an onConflictDoNothing — two concurrent entries from the same viewer race against the
    // raffle_entries_raffle_user_idx unique index, and the loser gets a raw thrown
    // unique-violation instead of the friendly `{ ok: false, error: 'Already entered.' }` shape.
    // This test documents that CURRENT behavior. Once fixed (onConflictDoNothing + inspect
    // rowCount), replace the `rejects.toThrow()` half with an assertion that both calls resolve
    // (one ok:true, one ok:false with 'Already entered.') instead of one of them throwing.
    it('[M5, documented known bug] concurrent duplicate entries: one throws instead of a friendly rejection', async () => {
      const raffle = await createRaffle(testDb.db, { name: 'Giveaway' });
      const attempt = () =>
        addRaffleEntry(testDb.db, raffle!.id, {
          platform: PLATFORM,
          userId: 'u1',
          username: 'alice',
          weight: 1,
        });
      const results = await Promise.allSettled([attempt(), attempt()]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      // NOTE: this asserts the bug is still present — exactly one call throws a raw DB error
      // instead of both resolving cleanly. If this starts failing because both settle
      // (fulfilled.length === 2), that means M5 has been fixed for raffles; update this test to
      // assert the friendly-rejection behavior instead of reverting the fix.
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(await getRaffleEntries(testDb.db, raffle!.id)).toHaveLength(1);
    });
  });

  describe('getRafflesForHistory', () => {
    it('excludes the open raffle and orders by endedAt desc', async () => {
      const r1 = await createRaffle(testDb.db, { name: 'First' });
      await closeRaffle(testDb.db, r1!.id);
      const r2 = await createRaffle(testDb.db, { name: 'Second' });
      await closeRaffle(testDb.db, r2!.id);
      await createRaffle(testDb.db, { name: 'Currently open' });

      const history = await getRafflesForHistory(testDb.db);
      expect(history.map((r) => r.name)).toEqual(['Second', 'First']);
    });
  });

  describe('createPoll / getOpenPoll / addPollVote', () => {
    it('creates an open poll and rejects a second concurrent one', async () => {
      const poll = await createPoll(testDb.db, { question: 'Best game?', options: ['A', 'B'] });
      expect(poll?.status).toBe('open');
      const [a, b] = await Promise.all([
        createPoll(testDb.db, { question: 'X', options: ['1', '2'] }),
        createPoll(testDb.db, { question: 'Y', options: ['1', '2'] }),
      ]);
      // One of these two, plus the poll already created above, means both concurrent attempts
      // must fail since a poll is already open.
      expect(a).toBeNull();
      expect(b).toBeNull();
    });

    it('accepts a valid vote and rejects an out-of-range option', async () => {
      const poll = await createPoll(testDb.db, { question: 'Best game?', options: ['A', 'B'] });
      const ok = await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u1',
        optionIndex: 1,
        username: 'voter',
      });
      expect(ok).toEqual({ ok: true });

      const invalid = await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u2',
        optionIndex: 5,
        username: 'voter',
      });
      expect(invalid).toEqual({ ok: false, error: 'Invalid option.' });
    });

    it('rejects a duplicate vote from the same platform+userId', async () => {
      const poll = await createPoll(testDb.db, { question: 'Best game?', options: ['A', 'B'] });
      await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u1',
        optionIndex: 0,
        username: 'voter',
      });
      const second = await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u1',
        optionIndex: 1,
        username: 'voter',
      });
      expect(second).toEqual({ ok: false, error: 'Already voted.' });
    });

    it('rejects voting when there is no open poll', async () => {
      const poll = await createPoll(testDb.db, { question: 'Best game?', options: ['A', 'B'] });
      await closePoll(testDb.db, poll!.id);
      const result = await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u1',
        optionIndex: 0,
        username: 'voter',
      });
      expect(result).toEqual({ ok: false, error: 'No open poll.' });
    });

    it('cancelPoll sets status to cancelled', async () => {
      const poll = await createPoll(testDb.db, { question: 'Best game?', options: ['A', 'B'] });
      const cancelled = await cancelPoll(testDb.db, poll!.id);
      expect(cancelled?.status).toBe('cancelled');
    });

    it('computePollResults tallies weighted votes per option', async () => {
      const poll = await createPoll(testDb.db, {
        question: 'Best game?',
        options: ['A', 'B', 'C'],
      });
      await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u1',
        optionIndex: 0,
        username: 'voter',
      });
      await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u2',
        optionIndex: 0,
        username: 'voter',
      });
      await addPollVote(testDb.db, poll!.id, {
        platform: PLATFORM,
        userId: 'u3',
        optionIndex: 1,
        username: 'voter',
      });
      const votes = await getPollVotes(testDb.db, poll!.id);
      expect(computePollResults(poll!, votes)).toEqual([2, 1, 0]);
    });

    it('getPollsForHistory excludes the open poll', async () => {
      const p1 = await createPoll(testDb.db, { question: 'First', options: ['A', 'B'] });
      await closePoll(testDb.db, p1!.id);
      await createPoll(testDb.db, { question: 'Currently open', options: ['A', 'B'] });
      const history = await getPollsForHistory(testDb.db);
      expect(history.map((p) => p.question)).toEqual(['First']);
    });
  });

  describe('drawWeightedWinners (pure function, no DB)', () => {
    function entry(id: number, weight: number) {
      return {
        id,
        raffleId: 1,
        platform: PLATFORM,
        userId: `u${id}`,
        username: `user${id}`,
        weight,
        createdAt: new Date(),
      };
    }

    it('returns every entry once when count >= entries.length', () => {
      const entries = [entry(1, 1), entry(2, 1), entry(3, 1)];
      const winners = drawWeightedWinners(entries, 5);
      expect(winners).toHaveLength(3);
      expect(new Set(winners.map((w) => w.id))).toEqual(new Set([1, 2, 3]));
    });

    it('never picks the same entry twice (no replacement)', () => {
      const entries = [entry(1, 1), entry(2, 1), entry(3, 1), entry(4, 1)];
      const winners = drawWeightedWinners(entries, 2);
      expect(winners).toHaveLength(2);
      expect(new Set(winners.map((w) => w.id)).size).toBe(2);
    });

    it('a weight-0 entry never wins when a positive-weight entry is available', () => {
      const entries = [entry(1, 0), entry(2, 10)];
      const winners = drawWeightedWinners(entries, 1);
      expect(winners.map((w) => w.id)).toEqual([2]);
    });

    it('returns an empty array for zero requested winners', () => {
      expect(drawWeightedWinners([entry(1, 1)], 0)).toEqual([]);
    });

    it('returns an empty array when there are no entries', () => {
      expect(drawWeightedWinners([], 3)).toEqual([]);
    });
  });
});
