/**
 * Real-Postgres test harness via Testcontainers — used by integration tests that need Drizzle's
 * actual query behavior instead of a hand-rolled `as unknown as Database` mock (see
 * docs/testing-integration.md for the full rationale: mocks drifted from reality more than once,
 * e.g. repo.test.ts's pruneOldLogs mock needing a hand rewrite when the real implementation
 * changed from `.delete().where()` to `.execute(sql...)`, with nothing catching the mismatch in
 * between).
 *
 * NOT part of the default `npx vitest run` suite — see vitest.integration.config.ts and this
 * repo's package.json `test:integration` script. Requires a working Docker daemon; not run in CI
 * today (Woodpecker's `test` step runs in a plain `node:24-alpine` image with no Docker socket —
 * see docs/testing-integration.md's "CI" section for why that's a deliberate, separate follow-up
 * rather than being wired in here).
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb } from '../src/client.js';
import { runMigrations } from '../src/run-migrations.js';

export interface TestDatabase {
  db: ReturnType<typeof createDb>;
  /** Truncates every table between tests so each test starts from an empty (but migrated)
   * schema, without paying the ~seconds-scale cost of starting a fresh container per test.
   * CASCADE handles FK-dependent tables in one statement rather than needing dependency-ordered
   * deletes; RESTART IDENTITY resets serial/bigserial sequences so row ids are deterministic
   * across tests (helps assertions that check "the first inserted row has id 1"). */
  reset(): Promise<void>;
  stop(): Promise<void>;
}

/** Boots one Postgres 16 container (matching docker-compose.yml's `postgres:16-alpine`, the
 * version this project actually runs), applies every real Drizzle migration via the same
 * runMigrations() core itself calls at startup, and returns a ready-to-query Database handle.
 * Call once per test FILE (in a `beforeAll`), not per test — container startup is the expensive
 * part (seconds), so tests within a file should share one container and call `reset()` between
 * them instead. */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'postgres:16-alpine',
  ).start();

  const connectionString = container.getConnectionUri();
  const db = createDb(connectionString);
  await runMigrations(db);

  async function reset(): Promise<void> {
    // information_schema, not a hardcoded table list — stays correct as the schema grows
    // without this file needing an update every time schema.ts gains a table. Drizzle's own
    // migration-tracking table lives in a separate `drizzle` schema (not `public`), so it's
    // naturally excluded here without needing an explicit filter for it.
    const rows = await db.execute<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    );
    const tables = rows.rows.map((r) => `"${r.tablename}"`).join(', ');
    if (tables) {
      await db.execute(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
    }
  }

  async function stop(): Promise<void> {
    await container.stop();
  }

  return { db, reset, stop };
}
