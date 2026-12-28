/**
 * Deliberately NOT re-exported from index.js's barrel (see package.json's separate
 * "./run-migrations" export instead — import from '@streamtool/db/run-migrations'). The dashboard
 * imports @streamtool/db too (Drizzle queries against Postgres directly), and its Next.js/
 * Turbopack build statically resolves every module reachable from the barrel it imports — the
 * `new URL('../drizzle', import.meta.url)` below points at a directory of .sql files, not a JS
 * module, which Turbopack can't bundle and fails the whole dashboard build on. Only core actually
 * needs this file; keeping it off the barrel keeps it out of every other consumer's bundle.
 */
import { fileURLToPath } from 'node:url';
import { createLogger } from '@streamtool/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import type { Database } from './client.js';

const log = createLogger('db');

// Resolved relative to this module's own compiled location (packages/db/dist/run-migrations.js),
// not the caller's CWD — core's WORKDIR is /repo, not packages/db, so a relative './drizzle'
// would resolve wrong depending on which service imports this.
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));

// Fixed, arbitrary 64-bit key for pg_advisory_lock — any process (any service in the stack, or
// the `make db-migrate` CLI) calling runMigrations() serializes against every other one via this
// same key, so whichever gets there first runs the migration and everyone else just blocks
// briefly then no-ops (drizzle's migrate() is idempotent — see the comment below). Value has no
// meaning beyond "not likely to collide with some other advisory lock use in this database";
// this codebase has none today.
const MIGRATION_LOCK_KEY = 837_461_029;

/**
 * Runs pending Drizzle migrations, serialized across every concurrent caller via a Postgres
 * advisory lock. Needed because drizzle-orm's own `migrate()` (node_modules/drizzle-orm/pg-core/
 * dialect.js) has no locking of its own — it reads the last-applied migration, then runs pending
 * ones in a transaction. Two processes racing a brand-new database can both read "no migrations
 * applied yet" before either commits, and both attempt the same CREATE TABLE/ALTER statements —
 * one wins, the other's transaction fails on a duplicate-object error.
 *
 * pg_advisory_lock is session-scoped (tied to the underlying connection, not a transaction), so the
 * lock, the migrations and the unlock share one connection. It is not one of the pool's: those have
 * time limits (client.ts), and neither a long migration nor the wait for another process's may be cut
 * off half way.
 */
export async function runMigrations(db: Database): Promise<void> {
  const client = new Client({ connectionString: db.$client.options.connectionString });
  // Without a listener a lost connection would end the process; the query fails and says so.
  client.on('error', () => {});
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    log.info('migrations applied (or already up to date)');
  } finally {
    await client.end(); // ends the session, and the lock with it
  }
}
