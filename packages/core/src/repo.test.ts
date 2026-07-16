import type { Database } from '@streamtool/db';
import { describe, expect, it, vi } from 'vitest';
import {
  adjustCounter,
  getCounterValue,
  pruneOldLogs,
  pruneStaleActiveViewers,
  resetCounter,
  setVariable,
} from './repo.js';

/** Fake Database whose .delete(table).where(cond) resolves to a fixed rowCount — enough to
 * exercise pruneStaleActiveViewers' single delete without a real Postgres connection. */
function fakeDeleteDb(rowCounts: number[]): Database {
  let call = 0;
  const builder = {
    delete: () => builder,
    where: async () => ({ rowCount: rowCounts[call++] ?? 0 }),
  };
  return builder as unknown as Database;
}

/** Fake Database whose .execute(sql`...`) resolves to a queued sequence of rowCounts — enough to
 * exercise pruneOldLogs' batched-DELETE loop (see repo.ts's pruneInBatches) without a real
 * Postgres connection. Each call consumes the next queued rowCount; running out mid-loop throws,
 * same failure mode as the pre-existing DB mocks elsewhere in this suite, so a test that doesn't
 * queue enough batches to reach termination fails loudly instead of hanging. */
function fakeExecuteDb(rowCounts: number[]): Database {
  let call = 0;
  return {
    execute: async () => {
      if (call >= rowCounts.length) {
        throw new Error('fakeExecuteDb: no queued rowCount for this call');
      }
      return { rowCount: rowCounts[call++] };
    },
  } as unknown as Database;
}

describe('pruneOldLogs', () => {
  it('deletes from both chat_messages and events in batches, and reports both totals', async () => {
    // chat_messages: one batch under PRUNE_BATCH_SIZE (12 < 10_000) — loop stops immediately.
    // events: a full batch (10_000) followed by a partial batch (34) — loop runs twice, total 10_034.
    const db = fakeExecuteDb([12, 10_000, 34]);
    const result = await pruneOldLogs(db, 90);
    expect(result).toEqual({ chatMessagesDeleted: 12, eventsDeleted: 10_034 });
  });

  it('reports zero deletions when nothing is older than the cutoff', async () => {
    const db = fakeExecuteDb([0, 0]);
    const result = await pruneOldLogs(db, 90);
    expect(result).toEqual({ chatMessagesDeleted: 0, eventsDeleted: 0 });
  });

  it('falls back to 0 (not undefined/NaN) when the driver reports no rowCount', async () => {
    const db = {
      execute: async () => ({ rowCount: undefined }),
    } as unknown as Database;
    const result = await pruneOldLogs(db, 30);
    expect(result).toEqual({ chatMessagesDeleted: 0, eventsDeleted: 0 });
  });
});

describe('pruneStaleActiveViewers', () => {
  it('reports how many gone-quiet viewers it evicted', async () => {
    const db = fakeDeleteDb([3]);
    const result = await pruneStaleActiveViewers(db, 5 * 60_000);
    expect(result).toBe(3);
  });

  it('falls back to 0 when the driver reports no rowCount', async () => {
    const builder = {
      delete: () => builder,
      where: async () => ({ rowCount: undefined }),
    };
    const db = builder as unknown as Database;
    expect(await pruneStaleActiveViewers(db, 5 * 60_000)).toBe(0);
  });
});

describe('setVariable', () => {
  /** Fake Database whose .update(...).set(...).where(...).returning(...) resolves to a
   * configurable row list, and whose .insert(...).values(...) is a spy — exercises the
   * update-then-insert-if-none-affected shape without a real Postgres connection. See
   * setVariable's own doc comment for why this replaced a plain onConflictDoUpdate. */
  function fakeUpsertDb(updateReturns: unknown[]) {
    const insertValues = vi.fn().mockResolvedValue(undefined);
    const updateBuilder = {
      set: () => updateBuilder,
      where: () => updateBuilder,
      returning: async () => updateReturns,
    };
    const builder = {
      update: () => updateBuilder,
      insert: () => ({ values: insertValues }),
    };
    return { db: builder as unknown as Database, insertValues };
  }

  it('does not insert when an existing row was updated', async () => {
    const { db, insertValues } = fakeUpsertDb([{ id: 1 }]);
    await setVariable(db, 'global', 'alerts_enabled', false);
    expect(insertValues).not.toHaveBeenCalled();
  });

  it('inserts a new row when nothing matched to update (first-ever write)', async () => {
    const { db, insertValues } = fakeUpsertDb([]);
    await setVariable(db, 'global', 'alerts_enabled', true);
    expect(insertValues).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'global', key: 'alerts_enabled', value: true }),
    );
  });
});

describe('counters', () => {
  const COUNTER_GLOBAL = { id: 1, name: 'Deaths', resetOnGameChange: false };
  const COUNTER_PER_GAME = { id: 2, name: 'Wins', resetOnGameChange: true };

  /** Each call site's sequence of selects is fully determined by repo.ts's own code — this just
   * hands back the next queued response per select().from()...limit() call, regardless of which
   * table it targeted. `insertReturning` backs the one insert().values().onConflictDoUpdate()
   * .returning() call adjustCounter/resetCounter make. */
  function fakeCounterDb(selectResponses: unknown[][], insertReturning?: unknown[]) {
    let call = 0;
    const selectChain = {
      from: () => selectChain,
      where: () => selectChain,
      orderBy: () => selectChain,
      limit: async () => selectResponses[call++] ?? [],
    };
    const insertChain = {
      values: () => insertChain,
      onConflictDoUpdate: () => insertChain,
      returning: async () => insertReturning ?? [],
    };
    const builder = { select: () => selectChain, insert: () => insertChain };
    return builder as unknown as Database;
  }

  it('getCounterValue returns 0 for a counter that does not exist, without inserting anything', async () => {
    const db = fakeCounterDb([[]]); // counters lookup finds nothing
    expect(await getCounterValue(db, 999)).toBe(0);
  });

  it('getCounterValue reads the global scope for a counter with resetOnGameChange off', async () => {
    const db = fakeCounterDb([[COUNTER_GLOBAL], [{ value: 5 }]]);
    expect(await getCounterValue(db, 1)).toBe(5);
  });

  it('getCounterValue reads the per-game scope for a counter with resetOnGameChange on', async () => {
    // selects in order: counters, then getVariable('current_game'), then counterValues
    const db = fakeCounterDb([[COUNTER_PER_GAME], [{ value: 'Elden Ring' }], [{ value: 9 }]]);
    expect(await getCounterValue(db, 2)).toBe(9);
  });

  it('getCounterValue falls back to global scope when resetOnGameChange is on but no game is known yet', async () => {
    const db = fakeCounterDb([[COUNTER_PER_GAME], [], [{ value: 2 }]]);
    expect(await getCounterValue(db, 2)).toBe(2);
  });

  it('adjustCounter returns null for a counter that does not exist', async () => {
    const db = fakeCounterDb([[]]);
    expect(await adjustCounter(db, 999, 1)).toBeNull();
  });

  it('adjustCounter returns the counter name and new value', async () => {
    const db = fakeCounterDb([[COUNTER_GLOBAL]], [{ value: 6 }]);
    expect(await adjustCounter(db, 1, 1)).toEqual({ name: 'Deaths', value: 6 });
  });

  it('resetCounter returns the counter reset to 0', async () => {
    const db = fakeCounterDb([[COUNTER_GLOBAL]], [{ value: 0 }]);
    expect(await resetCounter(db, 1)).toEqual({ name: 'Deaths', value: 0 });
  });
});
