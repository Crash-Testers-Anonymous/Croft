import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import journal from '../drizzle/meta/_journal.json' with { type: 'json' };
import type { Database } from './client.js';
import { waitForSchema } from './wait-for-schema.js';

const LATEST = Math.max(...journal.entries.map((e) => e.when));

interface State {
  tracked: boolean;
  tables: boolean;
  applied: number | null;
}

/** Answers waitForSchema's two reads from `next()`, which may throw like an unreachable server. */
function fakeDb(next: () => State) {
  let state: State;
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('to_regclass')) {
      state = next();
      return { rows: [{ tracked: state.tracked, tables: state.tables }] };
    }
    // pg returns bigint as a string.
    return { rows: [{ applied: state.applied === null ? null : String(state.applied) }] };
  });
  return { db: { $client: { query } } as unknown as Database, query };
}

const at = (applied: number | null): State => ({ tracked: true, tables: true, applied });

describe('waitForSchema', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('returns at once when the database has the newest migration', async () => {
    const { db, query } = fakeDb(() => at(LATEST));
    await waitForSchema(db);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('returns at once when the database is newer than the build (rollback)', async () => {
    const { db } = fakeDb(() => at(LATEST + 1000));
    await expect(waitForSchema(db)).resolves.toBeUndefined();
  });

  it('does not wait for a database managed with db:push (tables, no migration journal)', async () => {
    const { db } = fakeDb(() => ({ tracked: false, tables: true, applied: null }));
    await expect(waitForSchema(db)).resolves.toBeUndefined();
  });

  it('waits through an unreachable, empty and old database until it is current', async () => {
    const states: (State | Error)[] = [
      new Error('ECONNREFUSED'),
      { tracked: false, tables: false, applied: null },
      at(null),
      at(LATEST - 1),
      at(LATEST),
    ];
    const { db } = fakeDb(() => {
      const state = states.shift() as State | Error;
      if (state instanceof Error) throw state;
      return state;
    });
    const done = vi.fn();
    const waiting = waitForSchema(db, { intervalMs: 100 }).then(done);
    await vi.advanceTimersByTimeAsync(300);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    await waiting;
    expect(states).toEqual([]);
  });

  it('gives up after the time limit and says why', async () => {
    const { db } = fakeDb(() => at(LATEST - 1));
    const result = expect(waitForSchema(db, { timeoutMs: 1000, intervalMs: 100 })).rejects.toThrow(
      /still not at this build's newest migration after 1s/,
    );
    await vi.advanceTimersByTimeAsync(1100);
    await result;
  });
});
