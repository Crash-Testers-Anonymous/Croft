import type { Database } from '@streamtool/db';
import { describe, expect, it, vi } from 'vitest';
import { pruneOldLogs, pruneStaleActiveViewers, setVariable } from './repo.js';

/** Fake Database whose .delete(table).where(cond) resolves to a fixed rowCount — enough to
 * exercise pruneOldLogs' two sequential deletes without a real Postgres connection. */
function fakeDeleteDb(rowCounts: number[]): Database {
  let call = 0;
  const builder = {
    delete: () => builder,
    where: async () => ({ rowCount: rowCounts[call++] ?? 0 }),
  };
  return builder as unknown as Database;
}

describe('pruneOldLogs', () => {
  it('deletes from both chat_messages and events, and reports both counts', async () => {
    const db = fakeDeleteDb([12, 34]);
    const result = await pruneOldLogs(db, 90);
    expect(result).toEqual({ chatMessagesDeleted: 12, eventsDeleted: 34 });
  });

  it('reports zero deletions when nothing is older than the cutoff', async () => {
    const db = fakeDeleteDb([0, 0]);
    const result = await pruneOldLogs(db, 90);
    expect(result).toEqual({ chatMessagesDeleted: 0, eventsDeleted: 0 });
  });

  it('falls back to 0 (not undefined/NaN) when the driver reports no rowCount', async () => {
    const builder = {
      delete: () => builder,
      where: async () => ({ rowCount: undefined }),
    };
    const db = builder as unknown as Database;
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
