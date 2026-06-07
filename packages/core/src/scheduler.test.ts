import type { Database } from '@streamtool/db';
import { describe, expect, it } from 'vitest';
import { tryAdvisoryLock } from './scheduler.js';

/** Fake Database whose only method under test calls is `.execute(sql)`, standing in for the
 * `tx` passed to tryAdvisoryLock inside a real Postgres transaction. */
function fakeTx(rows: Array<{ locked: boolean }>): Database {
  return {
    execute: async () => ({ rows }),
  } as unknown as Database;
}

describe('tryAdvisoryLock', () => {
  it('reports acquired when pg_try_advisory_xact_lock returns true', async () => {
    const tx = fakeTx([{ locked: true }]);
    await expect(tryAdvisoryLock(tx, 1)).resolves.toBe(true);
  });

  it('reports not acquired when pg_try_advisory_xact_lock returns false', async () => {
    const tx = fakeTx([{ locked: false }]);
    await expect(tryAdvisoryLock(tx, 1)).resolves.toBe(false);
  });

  it('fails closed (not acquired) if the query returns no rows', async () => {
    const tx = fakeTx([]);
    await expect(tryAdvisoryLock(tx, 1)).resolves.toBe(false);
  });
});
