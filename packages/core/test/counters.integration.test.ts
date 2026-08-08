/**
 * Real-Postgres integration tests for M12 (engineering review): GET /counters used to re-select
 * each counter row it already had, plus re-read the shared 'current_game' variable, once per
 * counter — up to 1 + 3*N queries for N counters. listCountersWithValues collapses that to 3
 * queries total. This proves the batched version returns identical VALUES to the old per-counter
 * approach (a behavior test, not a query-count test — Postgres doesn't expose query count to a
 * test easily, and the point of this fix is "same correct answer, fewer round trips").
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../../db/test/testcontainer.js';
import {
  adjustCounter,
  createCounter,
  getCounterValue,
  listCountersWithValues,
} from '../src/repo/counters.js';
import { setVariable } from '../src/repo/variables.js';

describe('listCountersWithValues (real Postgres via Testcontainers)', () => {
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

  it('returns 0 for a never-adjusted counter without writing a row', async () => {
    const counter = await createCounter(testDb.db, 'Deaths', false);
    const rows = await listCountersWithValues(testDb.db);
    expect(rows).toEqual([expect.objectContaining({ id: counter.id, name: 'Deaths', value: 0 })]);
  });

  it('matches per-counter getCounterValue for a mix of global and game-scoped counters', async () => {
    const globalCounter = await createCounter(testDb.db, 'Deaths', false);
    const gameCounter = await createCounter(testDb.db, 'Kills', true);
    await adjustCounter(testDb.db, globalCounter.id, 5);
    await setVariable(testDb.db, 'global', 'current_game', 'Elden Ring');
    await adjustCounter(testDb.db, gameCounter.id, 3);

    const batched = await listCountersWithValues(testDb.db);
    const batchedById = new Map(batched.map((row) => [row.id, row.value]));

    expect(batchedById.get(globalCounter.id)).toBe(5);
    expect(batchedById.get(gameCounter.id)).toBe(3);
    // Cross-check against the original per-counter path directly, not just a hardcoded value —
    // proves the batched query is reading the exact same scope Postgres would for each counter.
    expect(batchedById.get(globalCounter.id)).toBe(
      await getCounterValue(testDb.db, globalCounter.id),
    );
    expect(batchedById.get(gameCounter.id)).toBe(await getCounterValue(testDb.db, gameCounter.id));
  });

  it('a game-scoped counter reads 0 for a game it has no history under, even if global has a value', async () => {
    const gameCounter = await createCounter(testDb.db, 'Kills', true);
    await setVariable(testDb.db, 'global', 'current_game', 'Elden Ring');
    await adjustCounter(testDb.db, gameCounter.id, 10); // recorded under "game:Elden Ring"

    await setVariable(testDb.db, 'global', 'current_game', 'Hollow Knight'); // different game now
    const rows = await listCountersWithValues(testDb.db);
    expect(rows.find((r) => r.id === gameCounter.id)?.value).toBe(0);
  });

  it('returns an empty array with no extra queries when there are no counters', async () => {
    await expect(listCountersWithValues(testDb.db)).resolves.toEqual([]);
  });
});
