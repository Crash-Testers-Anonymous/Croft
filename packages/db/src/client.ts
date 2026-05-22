import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

let pool: Pool | undefined;
let poolConnectionString: string | undefined;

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
    pool = new Pool({ connectionString });
    poolConnectionString = connectionString;
    // An idle client erroring (Postgres restart, network blip) emits an unhandled 'error' event on
    // the pool by default, which crashes the whole process rather than just losing one connection
    // — pg replaces the bad connection internally, we only need to observe and log it.
    pool.on('error', (err) => {
      console.error('[db] pool error on idle client:', err.message);
    });
  }
  return drizzle(pool, { schema });
}

export type Database = ReturnType<typeof createDb>;
export * as schema from './schema.js';
