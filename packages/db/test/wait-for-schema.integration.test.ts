/** waitForSchema against the journal table drizzle really writes. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { waitForSchema } from '../src/wait-for-schema.js';
import { startTestDatabase, type TestDatabase } from './testcontainer.js';

describe('waitForSchema (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  it('returns for a migrated database', async () => {
    await expect(waitForSchema(testDb.db, { timeoutMs: 0 })).resolves.toBeUndefined();
  });

  it('waits while the newest migration is missing, until it is recorded', async () => {
    const newest = await testDb.db.$client.query(
      `DELETE FROM drizzle.__drizzle_migrations
       WHERE created_at = (SELECT max(created_at) FROM drizzle.__drizzle_migrations)
       RETURNING hash, created_at`,
    );
    const done = vi.fn();
    const waiting = waitForSchema(testDb.db, { intervalMs: 50 }).then(done);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(done).not.toHaveBeenCalled();

    await testDb.db.$client.query(
      'INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
      [newest.rows[0].hash, newest.rows[0].created_at],
    );
    await waiting;
    expect(done).toHaveBeenCalled();
  });
});
