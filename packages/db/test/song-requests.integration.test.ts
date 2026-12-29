import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { loyaltyLedger, loyaltyPoints, songRequests } from '../src/schema.js';
import { endSongRequests } from '../src/song-requests.js';
import { startTestDatabase, type TestDatabase } from './testcontainer.js';

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await startTestDatabase();
}, 60_000);
afterAll(() => testDb.stop());
beforeEach(async () => {
  await testDb.reset();
  await testDb.db.insert(loyaltyPoints).values([
    { ...ann, balance: 10 },
    { ...bob, balance: 0 },
  ]);
});

const ann = { platform: 'twitch', userId: 'u1', username: 'ann' };
const bob = { platform: 'kick', userId: 'u1', username: 'bob' };
const ask = async (viewer: typeof ann, cost: number) => {
  const [row] = await testDb.db
    .insert(songRequests)
    .values({ ...viewer, query: 'x', cost })
    .returning();
  return row.id;
};
const balances = async () =>
  Object.fromEntries(
    (await testDb.db.select().from(loyaltyPoints)).map((p) => [p.username, p.balance]),
  );

it('gives the points back exactly once when a song could not be played', async () => {
  const id = await ask(ann, 50);
  const both = await Promise.all([1, 2].map(() => endSongRequests(testDb.db, 'rejected', id)));
  expect(both.flat()).toMatchObject([{ username: 'ann', platform: 'twitch', cost: 50 }]);
  expect(await balances()).toEqual({ ann: 60, bob: 0 });
  expect(await testDb.db.select().from(loyaltyLedger)).toMatchObject([
    { ...{ platform: 'twitch', userId: 'u1' }, delta: 50, reason: 'songrequest-refund' },
  ]);
});

it('keeps the points of a song that played, also when it is given up on later', async () => {
  const id = await ask(ann, 50);
  expect(await endSongRequests(testDb.db, 'played', id)).toEqual([]);
  expect(await endSongRequests(testDb.db, 'rejected', id)).toEqual([]);
  expect(await balances()).toEqual({ ann: 10, bob: 0 });
});

it('gives back everything that still waited when speech restarts, to the right viewers', async () => {
  await Promise.all([ask(ann, 50), ask(ann, 20), ask(bob, 5), ask(bob, 0)]);
  const back = await endSongRequests(testDb.db, 'rejected');
  expect(back.map((r) => r.cost).sort()).toEqual([20, 5, 50]);
  expect(await balances()).toEqual({ ann: 80, bob: 5 });
  const waiting = await testDb.db
    .select()
    .from(songRequests)
    .where(eq(songRequests.status, 'queued'));
  expect(waiting).toEqual([]);
});
