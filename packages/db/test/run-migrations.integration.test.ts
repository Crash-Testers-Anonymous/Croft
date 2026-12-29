/**
 * Real-Postgres integration tests for runMigrations' advisory-lock serialization — the guarantee
 * repo.test.ts's mocked-db unit tests can't exercise (a mock has no actual lock contention to
 * race against). See db/test/testcontainer.ts's own doc comment for why this needs a real
 * Postgres container instead of a mock, and vitest.integration.config.ts for how this suite is
 * invoked separately from the default `npx vitest run`.
 */

import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/run-migrations.js';
import * as schema from '../src/schema.js';
import { startTestDatabase, type TestDatabase } from './testcontainer.js';

/** Builds an independent Database handle (its own pg.Pool) against the same connection string —
 * standing in for two separate PROCESSES (e.g. two core replicas, or a `make db-migrate` CLI run
 * racing a service's own startMigrations() call) each with their own pool, which is what
 * runMigrations is actually meant to serialize against. Deliberately NOT createDb() from
 * client.ts: that function is a per-PROCESS singleton (refuses a second call with a different
 * connection string) — appropriate for real services, but it means it can't be used twice in one
 * test process to simulate two independent callers. */
function independentDbHandle(connectionString: string) {
  const pool = new Pool({ connectionString, max: 5 });
  return { db: drizzle(pool, { schema }), pool };
}

describe('runMigrations (real Postgres via Testcontainers)', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await startTestDatabase();
  }, 60_000);

  afterAll(async () => {
    await testDb.stop();
  });

  it('applies every migration to a fresh database (sanity check on the harness itself)', async () => {
    const rows = await testDb.db.execute<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const tableNames = rows.rows.map((r) => r.tablename);
    // Spot-check a handful of tables from different migrations rather than asserting the full
    // list — keeps this test from needing an update every time schema.ts gains a table, while
    // still failing loudly if migrations silently stopped applying.
    expect(tableNames).toEqual(
      expect.arrayContaining(['users', 'actions', 'triggers', 'events', 'counters', 'variables']),
    );
  });

  it('leaves no command it seeds without a description', async () => {
    const { rows } = await testDb.db.execute(
      sql`select name from actions where coalesce(description, '') = '' order by name`,
    );
    expect(rows).toEqual([]);
  });

  it('is idempotent — a second call against an already-migrated database is a safe no-op', async () => {
    // testDb.db already ran migrations once in beforeAll; running again must not throw (drizzle's
    // own migrate() reads the last-applied migration and skips anything already recorded).
    await expect(runMigrations(testDb.db)).resolves.toBeUndefined();
  });

  it('testDb.reset() truncates data but leaves the migrated schema intact', async () => {
    const [user] = await testDb.db
      .insert(schema.users)
      .values({ username: 'reset-check', passwordHash: 'x' })
      .returning();
    expect(user.id).toBeGreaterThan(0);

    await testDb.reset();

    const rows = await testDb.db.select().from(schema.users);
    expect(rows).toEqual([]);

    // Sequence reset (RESTART IDENTITY) — a fresh insert after reset() gets id 1 again, not a
    // continuation of whatever the pre-reset sequence had reached. Matters for tests elsewhere
    // that assert on a specific expected id rather than just "some id was returned."
    const [reinserted] = await testDb.db
      .insert(schema.users)
      .values({ username: 'after-reset', passwordHash: 'x' })
      .returning();
    expect(reinserted.id).toBe(1);
  });

  it('serializes two concurrent callers racing a brand-new database — the actual bug this exists to prevent', async () => {
    // A completely separate Postgres database (not testDb's, which already has migrations
    // applied) — this test specifically wants the "brand new, nothing migrated yet" race
    // condition run-migrations.ts's own doc comment describes: drizzle-orm's migrate() has no
    // locking of its own, so two processes both reading "no migrations applied yet" before
    // either commits would otherwise both attempt the same CREATE TABLE statements.
    const raceDbName = 'migration_race_test';
    await testDb.db.execute(`CREATE DATABASE ${raceDbName}`);
    const baseUri = new URL(testDb.db.$client.options.connectionString ?? '');
    const raceUri = new URL(baseUri.toString());
    raceUri.pathname = `/${raceDbName}`;

    const caller1 = independentDbHandle(raceUri.toString());
    const caller2 = independentDbHandle(raceUri.toString());
    try {
      // Both fire "simultaneously" — Promise.all, not sequential awaits — so this genuinely
      // exercises the race rather than just calling runMigrations twice in a row (which would
      // trivially serialize on its own regardless of whether the advisory lock worked at all).
      await expect(
        Promise.all([runMigrations(caller1.db), runMigrations(caller2.db)]),
      ).resolves.toBeDefined();

      // Both callers must agree the schema is fully applied — if the lock had failed to
      // serialize them, one caller's transaction would have failed on a duplicate-object error
      // (CREATE TABLE colliding with the other caller's own in-flight CREATE TABLE) and this
      // table wouldn't exist, or migrations would only be partially applied.
      const rows = await caller1.db.execute<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
      );
      expect(rows.rows.map((r) => r.tablename)).toEqual(
        expect.arrayContaining(['users', 'actions', 'events']),
      );
    } finally {
      await caller1.pool.end();
      await caller2.pool.end();
      await testDb.db.execute(`DROP DATABASE ${raceDbName}`);
    }
  });

  it('waits for another process as long as it takes, whatever time limits the pool has', async () => {
    const connectionString = testDb.db.$client.options.connectionString as string;
    const pool = new Pool({ connectionString, statement_timeout: 100, query_timeout: 150 });
    const other = new Pool({ connectionString });
    const holder = await other.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(837461029)');
      const migrating = runMigrations(drizzle(pool, { schema }));
      setTimeout(() => void holder.query('SELECT pg_advisory_unlock(837461029)'), 600);
      await expect(migrating).resolves.toBeUndefined();
    } finally {
      holder.release();
      await Promise.all([pool.end(), other.end()]);
    }
  });
});
