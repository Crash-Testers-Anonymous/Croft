/**
 * Only core applies migrations (run-migrations.ts), and on a deploy every service starts at the same
 * time. Every other service calls waitForSchema() before its first query, so it never reads a table
 * or column that does not exist yet.
 */
import { createLogger, intEnv } from '@streamtool/shared';
// A JSON import, not a file read, so the dashboard's bundler can include it.
import journal from '../drizzle/meta/_journal.json' with { type: 'json' };
import type { Database } from './client.js';

const log = createLogger('db');

// The `when` of the newest migration in this build, which drizzle stores as created_at.
const LATEST_MIGRATION = Math.max(...journal.entries.map((entry) => entry.when));

// Below core's startup probe budget (/ready every 10 s, 30 failures), so this message gets logged.
const DEFAULT_TIMEOUT_MS = 240_000;
const DEFAULT_INTERVAL_MS = 2_000;

/** Why the database cannot be used yet, or undefined when it can. */
async function whyNotReady(db: Database): Promise<string | undefined> {
  try {
    const found = await db.$client.query(
      `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS tracked,
              EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public') AS tables`,
    );
    const { tracked, tables } = found.rows[0];
    // Tables but no journal: a development database made with `db:push`, so nothing to wait for.
    if (!tracked) return tables ? undefined : 'no migration has run yet';
    const result = await db.$client.query(
      'SELECT max(created_at) AS applied FROM drizzle.__drizzle_migrations',
    );
    // A newer database than this build (a rollback) is fine.
    if (Number(result.rows[0].applied) >= LATEST_MIGRATION) return undefined;
    return 'core has not applied the newest migration yet';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Resolves once the database has the newest migration this build knows; rejects after the time limit.
 * Call it before the service listens, so /ready does not answer while it waits.
 */
export async function waitForSchema(
  db: Database,
  {
    timeoutMs = intEnv('DB_SCHEMA_WAIT_TIMEOUT_MS', DEFAULT_TIMEOUT_MS),
    intervalMs = DEFAULT_INTERVAL_MS,
  } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let reason = await whyNotReady(db);
  if (!reason) return;
  log.info('waiting for the database migrations before starting', { reason, timeoutMs });
  while (reason) {
    if (Date.now() >= deadline) {
      throw new Error(
        `database is still not at this build's newest migration after ${timeoutMs / 1000}s: ${reason}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    reason = await whyNotReady(db);
  }
  log.info('database migrations are in place');
}
