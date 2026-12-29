import { afterAll, beforeAll, expect, it } from 'vitest';
import { settleRedemption } from '../src/redemptions.js';
import {
  loyaltyLedger,
  loyaltyPoints,
  redemptionLog,
  redemptionStoreItems,
} from '../src/schema.js';
import { startTestDatabase, type TestDatabase } from './testcontainer.js';

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
}, 60_000);
afterAll(() => testDb.stop());

it('gives the points of a rejected redemption back exactly once, at the price that was paid', async () => {
  const { db } = testDb;
  const viewer = { platform: 'twitch', userId: 'u1', username: 'ann' };
  const [item] = await db
    .insert(redemptionStoreItems)
    .values({ name: 'Song', cost: 500, fulfillmentType: 'manual' }) // dearer than when it was bought
    .returning();
  await db.insert(loyaltyPoints).values({ ...viewer, balance: 10 });
  const [bought, done] = await db
    .insert(redemptionLog)
    .values([
      { ...viewer, itemId: item.id, status: 'pending', cost: 100 },
      { ...viewer, itemId: item.id, status: 'pending', cost: 100 },
    ])
    .returning();

  const twice = await Promise.all([1, 2].map(() => settleRedemption(db, bought.id, 'rejected')));
  expect(twice.sort()).toEqual([false, true]);
  expect(await settleRedemption(db, done.id, 'fulfilled')).toBe(true);
  expect(await settleRedemption(db, done.id, 'rejected')).toBe(false);

  expect((await db.select().from(loyaltyPoints))[0].balance).toBe(110);
  expect((await db.select().from(loyaltyLedger)).map((l) => l.delta)).toEqual([100]);
});
