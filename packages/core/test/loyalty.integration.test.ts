/**
 * Real-Postgres integration tests for the loyalty/redemption/song-request money paths in
 * packages/core/src/repo/loyalty.ts. These specifically exist to prove (or disprove) concurrency
 * safety — a mocked db has no real row-locking to race against, so a mock-based test can only
 * ever assert "the SQL we generate looks like X", never "two concurrent callers actually can't
 * both succeed". See packages/db/test/testcontainer.ts for the harness this reuses (same one
 * db/test/run-migrations.integration.test.ts uses) and vitest.integration.config.ts for how this
 * file gets picked up separately from the default `npx vitest run` (needs a real Docker daemon).
 */
// Not a package-specifier import — db's package.json "exports" only publishes "." and
// "./run-migrations" (its public API), not "./test/*". The harness itself is test-only
// infrastructure shared across packages via a plain relative path, the same way
// db/test/run-migrations.integration.test.ts reaches it from within the same package.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  addSongRequest,
  adjustLoyaltyBalance,
  findLoyaltyAccountByUsername,
  getLeaderboard,
  getLoyaltyBalance,
  getLoyaltyHistory,
  redeemStoreItem,
  transferLoyaltyPoints,
} from '../src/repo/loyalty.js';

const PLATFORM = 'twitch';

describe('loyalty repo (real Postgres via Testcontainers)', () => {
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

  describe('adjustLoyaltyBalance', () => {
    it('creates a balance row on first adjustment and floors at zero', async () => {
      const balance = await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', -100, 'test');
      expect(balance).toBe(0);
    });

    it('accumulates across multiple calls', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 50, 'watch');
      const balance = await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 25, 'cheer');
      expect(balance).toBe(75);
    });

    it('survives concurrent adjustments without lost updates (GREATEST(0, balance+delta) is atomic)', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 0, 'seed');
      // 20 concurrent +10 adjustments — a naive read-then-write implementation would lose most
      // of these under real concurrency; the atomic SQL expression should not.
      await Promise.all(
        Array.from({ length: 20 }, () =>
          adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 10, 'concurrent'),
        ),
      );
      const balance = await getLoyaltyBalance(testDb.db, PLATFORM, 'u1');
      expect(balance).toBe(200);
    });
  });

  describe('findLoyaltyAccountByUsername', () => {
    it('finds a case-insensitive match', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'AliceCodes', 100, 'seed');
      const found = await findLoyaltyAccountByUsername(testDb.db, PLATFORM, 'alicecodes');
      expect(found?.userId).toBe('u1');
    });

    it('returns null for an unknown username', async () => {
      const found = await findLoyaltyAccountByUsername(testDb.db, PLATFORM, 'nobody');
      expect(found).toBeNull();
    });
  });

  describe('transferLoyaltyPoints', () => {
    it('moves points from sender to recipient and records both ledger entries', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'sender', 'alice', 100, 'seed');
      const result = await transferLoyaltyPoints(
        testDb.db,
        PLATFORM,
        { userId: 'sender', username: 'alice' },
        { userId: 'recipient', username: 'bob' },
        40,
      );
      expect(result).toEqual({ fromBalance: 60, toBalance: 40 });

      const senderHistory = await getLoyaltyHistory(testDb.db, PLATFORM, 'sender');
      const recipientHistory = await getLoyaltyHistory(testDb.db, PLATFORM, 'recipient');
      // sender has 2 ledger rows: the initial 'seed' adjustment plus this transfer's 'gift-sent'
      expect(senderHistory).toHaveLength(2);
      expect(senderHistory[0]?.reason).toBe('gift-sent');
      expect(recipientHistory).toHaveLength(1);
      expect(recipientHistory[0]?.reason).toBe('gift-received');
    });

    it('returns null (no changes) when the sender has an insufficient balance', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'sender', 'alice', 10, 'seed');
      const result = await transferLoyaltyPoints(
        testDb.db,
        PLATFORM,
        { userId: 'sender', username: 'alice' },
        { userId: 'recipient', username: 'bob' },
        40,
      );
      expect(result).toBeNull();
      expect(await getLoyaltyBalance(testDb.db, PLATFORM, 'sender')).toBe(10);
      expect(await getLoyaltyBalance(testDb.db, PLATFORM, 'recipient')).toBe(0);
    });

    it('returns null for a sender with no loyalty_points row at all', async () => {
      const result = await transferLoyaltyPoints(
        testDb.db,
        PLATFORM,
        { userId: 'ghost', username: 'ghost' },
        { userId: 'recipient', username: 'bob' },
        1,
      );
      expect(result).toBeNull();
    });

    // --- C1 regression: fires TWO concurrent transfers of the sender's ENTIRE balance at the
    // same recipient. transferLoyaltyPoints checks `senderRow.balance < amount` via a plain
    // SELECT, then performs an unconditional `UPDATE ... SET balance = balance - amount` with
    // no `WHERE balance >= amount` guard (unlike redeemStoreItem/addSongRequest in this same
    // file, which both use that conditional-UPDATE pattern). Two transfers can both pass the
    // initial SELECT-based check before either commits its deduction, double-spending the
    // sender's balance. This test MUST fail against the current implementation and MUST pass
    // once transferLoyaltyPoints is fixed to use the same conditional-UPDATE + zero-rows-updated
    // rejection pattern as its siblings.
    it('does not allow two concurrent transfers to double-spend the same balance (C1)', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'sender', 'alice', 100, 'seed');

      const [resultA, resultB] = await Promise.all([
        transferLoyaltyPoints(
          testDb.db,
          PLATFORM,
          { userId: 'sender', username: 'alice' },
          { userId: 'recipientA', username: 'bob' },
          100,
        ),
        transferLoyaltyPoints(
          testDb.db,
          PLATFORM,
          { userId: 'sender', username: 'alice' },
          { userId: 'recipientB', username: 'carol' },
          100,
        ),
      ]);

      const successCount = [resultA, resultB].filter((r) => r !== null).length;
      // At most one of the two transfers may succeed — the sender only had 100 points.
      expect(successCount).toBe(1);

      const senderBalance = await getLoyaltyBalance(testDb.db, PLATFORM, 'sender');
      // The sender's balance must never go negative, no matter how many transfers race.
      expect(senderBalance).toBeGreaterThanOrEqual(0);

      const recipientABalance = await getLoyaltyBalance(testDb.db, PLATFORM, 'recipientA');
      const recipientBBalance = await getLoyaltyBalance(testDb.db, PLATFORM, 'recipientB');
      // Total points in the system must be conserved — no points may be created out of thin air.
      expect(senderBalance + recipientABalance + recipientBBalance).toBe(100);
    });
  });

  describe('redeemStoreItem (positive control — already uses the conditional-UPDATE pattern)', () => {
    async function seedItem(
      cost: number,
      fulfillmentType: 'manual' | 'action_trigger' = 'action_trigger',
    ) {
      const [item] = await testDb.db
        .execute<{ id: number }>(
          `INSERT INTO redemption_store_items (name, cost, enabled, fulfillment_type)
           VALUES ('Test Item', ${cost}, true, '${fulfillmentType}') RETURNING id`,
        )
        .then((r) => r.rows);
      return item!.id;
    }

    it('rejects redemption when balance is insufficient', async () => {
      const itemId = await seedItem(500);
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 100, 'seed');
      const result = await redeemStoreItem(testDb.db, itemId, PLATFORM, 'u1', 'alice');
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Insufficient/);
    });

    it('only allows ONE of two concurrent redemptions when balance covers exactly one', async () => {
      const itemId = await seedItem(100);
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 100, 'seed');

      const [a, b] = await Promise.all([
        redeemStoreItem(testDb.db, itemId, PLATFORM, 'u1', 'alice'),
        redeemStoreItem(testDb.db, itemId, PLATFORM, 'u1', 'alice'),
      ]);

      const successCount = [a, b].filter((r) => r.ok).length;
      expect(successCount).toBe(1);
      expect(await getLoyaltyBalance(testDb.db, PLATFORM, 'u1')).toBe(0);
    });
  });

  describe('addSongRequest (positive control — same conditional-UPDATE pattern)', () => {
    it('rejects when balance is insufficient and does not enqueue', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 5, 'seed');
      const result = await addSongRequest(testDb.db, PLATFORM, 'u1', 'alice', 'some song', 50);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/Insufficient/);
    });

    it('free requests (cost 0) bypass the balance check entirely', async () => {
      const result = await addSongRequest(testDb.db, PLATFORM, 'u1', 'alice', 'free song', 0);
      expect(result.ok).toBe(true);
    });

    it('only allows ONE of two concurrent paid requests when balance covers exactly one', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'u1', 'alice', 50, 'seed');
      const [a, b] = await Promise.all([
        addSongRequest(testDb.db, PLATFORM, 'u1', 'alice', 'song A', 50),
        addSongRequest(testDb.db, PLATFORM, 'u1', 'alice', 'song B', 50),
      ]);
      const successCount = [a, b].filter((r) => r.ok).length;
      expect(successCount).toBe(1);
      expect(await getLoyaltyBalance(testDb.db, PLATFORM, 'u1')).toBe(0);
    });
  });

  // C6: getLeaderboard ORDER BY balance DESC LIMIT n had no supporting index — the fix is a
  // migration (loyalty_points_balance_idx), which Postgres will pick automatically once it
  // exists, so there's nothing index-specific to assert here. What actually needs coverage —
  // and was previously untested — is that the ordering/limiting behavior itself is correct.
  describe('getLeaderboard', () => {
    it('orders by balance descending', async () => {
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'low', 'low-user', 10, 'seed');
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'high', 'high-user', 500, 'seed');
      await adjustLoyaltyBalance(testDb.db, PLATFORM, 'mid', 'mid-user', 100, 'seed');

      const leaderboard = await getLeaderboard(testDb.db);
      expect(leaderboard.map((row) => row.username)).toEqual(['high-user', 'mid-user', 'low-user']);
      expect(leaderboard.map((row) => row.balance)).toEqual([500, 100, 10]);
    });

    it('respects the limit argument', async () => {
      for (let i = 0; i < 5; i++) {
        await adjustLoyaltyBalance(testDb.db, PLATFORM, `u${i}`, `user${i}`, i, 'seed');
      }
      const leaderboard = await getLeaderboard(testDb.db, 2);
      expect(leaderboard).toHaveLength(2);
    });
  });
});
