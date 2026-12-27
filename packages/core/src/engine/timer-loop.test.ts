import type { Database } from '@streamtool/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as executor from '../executor.js';
import * as gates from '../repo/timer-rules.js';
import * as repo from '../repo.js';
import { startScheduledTriggerLoop } from '../scheduler.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('timer loop', () => {
  it('runs claimed timers only after the claiming transaction has committed', async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const tx = { execute: async () => ({ rows: [{ locked: true }] }) };
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<void>) => {
        await fn(tx);
        order.push('commit');
      },
    } as unknown as Database;
    vi.spyOn(repo, 'loadDueScheduledTriggers').mockResolvedValue([
      { actions: { id: 3 }, scheduled_triggers: { id: 9 } },
      { actions: { id: 4 }, scheduled_triggers: { id: 10 } },
    ] as never);
    vi.spyOn(gates, 'loadTimerGates').mockResolvedValue(new Map());
    vi.spyOn(repo, 'markScheduledTriggerRan').mockImplementation(async (_db, id) => {
      order.push(`claim ${id}`);
    });
    vi.spyOn(executor, 'runActionById').mockImplementation(async (id, _event, deps) => {
      order.push(`run ${id}${deps.db === db ? '' : ' inside the transaction'}`);
      if (id === 3) throw new Error('boom');
    });

    const timer = startScheduledTriggerLoop({ db, publisher: {} as never });
    await vi.advanceTimersByTimeAsync(5000);
    clearInterval(timer);

    expect(order).toEqual(['claim 9', 'claim 10', 'commit', 'run 3', 'run 4']);
  });
});
