import { createLogger, intEnv } from '@streamtool/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

const log = createLogger('db');

let pool: Pool | undefined;
let poolConnectionString: string | undefined;

// Every one of the ~9 services in this stack (ai, core, dashboard, integrations, overlays,
// tiktok, tts, twitch, youtube) calls createDb() once at startup, and pg's Pool default `max`
// is 10 connections. Nine services x 10 is a 90-connection ceiling against Postgres's own
// default max_connections of 100 — one extra replica, a migration process, or an admin `psql`
// session away from "too many clients" failures across the whole stack. Keep each service's
// pool small by default; every value below is overridable per-service via env if a given
// service genuinely needs more headroom.
const DEFAULT_POOL_MAX = 5;
// A stuck query or an abandoned transaction (e.g. a crashed request that never committed/rolled
// back) would otherwise hold a pool connection forever, slowly starving the pool down to zero.
const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
const DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = 30_000;
// How long a query may wait for a connection, and for an answer. The second is for a server that is
// gone without a word: a slow query is ended by the server first (statement_timeout). Migrations
// have none of these, see run-migrations.ts.
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const ANSWER_SLACK_MS = 5_000;

/** One pooled connection per process. Every service calls this once at startup. */
export function createDb(connectionString = process.env.DATABASE_URL) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set.');
  }
  if (pool && connectionString !== poolConnectionString) {
    // The old `pool ??= new Pool(...)` silently ignored a second, different connectionString and
    // returned a client bound to the FIRST one — surfacing that as an error instead, since nothing
    // in this codebase actually intends to run two pools in one process.
    throw new Error(
      'createDb() was already called with a different DATABASE_URL in this process — ' +
        'each process may only use one Postgres connection pool.',
    );
  }
  if (!pool) {
    const statementTimeout = intEnv('DB_STATEMENT_TIMEOUT_MS', DEFAULT_STATEMENT_TIMEOUT_MS);
    pool = new Pool({
      connectionString,
      max: intEnv('DB_POOL_MAX', DEFAULT_POOL_MAX),
      connectionTimeoutMillis: intEnv('DB_CONNECT_TIMEOUT_MS', DEFAULT_CONNECT_TIMEOUT_MS),
      statement_timeout: statementTimeout,
      query_timeout: statementTimeout && statementTimeout + ANSWER_SLACK_MS,
      idle_in_transaction_session_timeout: intEnv(
        'DB_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS',
        DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
      ),
    });
    poolConnectionString = connectionString;
    // An idle client erroring (Postgres restart, network blip) emits an unhandled 'error' event on
    // the pool by default, which crashes the whole process rather than just losing one connection
    // — pg replaces the bad connection internally, we only need to observe and log it.
    pool.on('error', (err) => {
      log.error('pool error on idle client', { error: err.message });
    });
    // The pool listens only while a client is idle. One that loses its connection inside a transaction
    // would end the process; its query, or the next one, fails anyway and says so.
    pool.on('connect', (client) => client.on('error', () => {}));
  }
  return drizzle(pool, { schema });
}

/** Cheapest possible round trip to confirm Postgres is actually reachable — used by each
 * service's GET /ready (see @streamtool/shared's readiness.ts), not by /health, which stays a
 * pure liveness check. Throws if createDb() was never called in this process. */
export async function pingDb(): Promise<void> {
  if (!pool) {
    throw new Error('pingDb() called before createDb() — no pool to ping.');
  }
  await pool.query('SELECT 1');
}

/** Ends the pooled connection — called from each service's graceful-shutdown handler (see
 * @streamtool/shared's shutdown.ts) so a SIGTERM doesn't just abandon open Postgres connections.
 * A no-op if createDb() was never called. */
export async function closeDb(): Promise<void> {
  if (!pool) return;
  await pool.end();
  pool = undefined;
  poolConnectionString = undefined;
}

export type Database = ReturnType<typeof createDb>;
export * as schema from './schema.js';
