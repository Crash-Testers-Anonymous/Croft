import type { Database } from '@streamtool/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as repo from './repo.js';
import {
  DEFAULT_RETENTION_DAYS,
  startRetentionPruneLoop,
  startWatchTimeLoop,
  tryAdvisoryLock,
} from './scheduler.js';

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

describe('startRetentionPruneLoop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** A fake Database whose .transaction(fn) invokes fn with a tx whose .execute always reports
   * the advisory lock as acquired (locked: true) — tryAdvisoryLock itself is covered separately
   * above, so this stands in for "lock acquired" without a real Postgres connection. */
  function fakeDepsWithLock(locked: boolean) {
    const tx = { execute: async () => ({ rows: [{ locked }] }) };
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<void>) => fn(tx),
    } as unknown as Database;
    return { db, publisher: {} as never };
  }

  it('prunes using the configured retentionDays when the advisory lock is acquired', async () => {
    vi.useFakeTimers();
    vi.spyOn(repo, 'getLoggingSettings').mockResolvedValue({
      chatLoggingEnabled: true,
      eventLoggingEnabled: true,
      retentionDays: 14,
    });
    const pruneSpy = vi
      .spyOn(repo, 'pruneOldLogs')
      .mockResolvedValue({ chatMessagesDeleted: 3, eventsDeleted: 2 });

    const deps = fakeDepsWithLock(true);
    const timer = startRetentionPruneLoop(deps);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

    expect(pruneSpy).toHaveBeenCalledWith(expect.anything(), 14);
    clearInterval(timer);
  });

  it('falls back to DEFAULT_RETENTION_DAYS when no retentionDays setting is configured', async () => {
    vi.useFakeTimers();
    vi.spyOn(repo, 'getLoggingSettings').mockResolvedValue({
      chatLoggingEnabled: false,
      eventLoggingEnabled: false,
      retentionDays: undefined,
    });
    const pruneSpy = vi
      .spyOn(repo, 'pruneOldLogs')
      .mockResolvedValue({ chatMessagesDeleted: 0, eventsDeleted: 0 });

    const deps = fakeDepsWithLock(true);
    const timer = startRetentionPruneLoop(deps);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

    expect(pruneSpy).toHaveBeenCalledWith(expect.anything(), DEFAULT_RETENTION_DAYS);
    clearInterval(timer);
  });

  it('does not prune when the advisory lock is not acquired (another replica is running it)', async () => {
    vi.useFakeTimers();
    const pruneSpy = vi.spyOn(repo, 'pruneOldLogs');

    const deps = fakeDepsWithLock(false);
    const timer = startRetentionPruneLoop(deps);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);

    expect(pruneSpy).not.toHaveBeenCalled();
    clearInterval(timer);
  });
});

describe('startWatchTimeLoop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function fakeDepsWithLock(locked: boolean) {
    const tx = { execute: async () => ({ rows: [{ locked }] }) };
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<void>) => fn(tx),
    } as unknown as Database;
    return { db, publisher: {} as never };
  }

  it('prunes stale active viewers before accruing points, when the lock is acquired', async () => {
    vi.useFakeTimers();
    const pruneSpy = vi.spyOn(repo, 'pruneStaleActiveViewers').mockResolvedValue(2);
    const accrueSpy = vi.spyOn(repo, 'accrueWatchTimePoints').mockResolvedValue(5);

    const deps = fakeDepsWithLock(true);
    // testOverrideRate=1 skips the DB-driven repo.getWatchTimeRates read entirely (see
    // startWatchTimeLoop's doc comment) and reproduces the old flat-rate-for-everyone behavior.
    const timer = startWatchTimeLoop(deps, 1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(pruneSpy).toHaveBeenCalledWith(expect.anything(), expect.any(Number));
    expect(accrueSpy).toHaveBeenCalledWith(expect.anything(), {}, 1);
    // Prune runs first — an already-stale row shouldn't earn one more tick of points on its way out.
    expect(pruneSpy.mock.invocationCallOrder[0]).toBeLessThan(
      accrueSpy.mock.invocationCallOrder[0],
    );
    clearInterval(timer);
  });

  it('reads DB-configured per-platform rates when no test override is given', async () => {
    vi.useFakeTimers();
    vi.spyOn(repo, 'pruneStaleActiveViewers').mockResolvedValue(0);
    const ratesSpy = vi
      .spyOn(repo, 'getWatchTimeRates')
      .mockResolvedValue({ twitch: 2, tiktok: 3 });
    const accrueSpy = vi.spyOn(repo, 'accrueWatchTimePoints').mockResolvedValue(0);

    const deps = fakeDepsWithLock(true);
    const timer = startWatchTimeLoop(deps);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(ratesSpy).toHaveBeenCalledWith(expect.anything());
    expect(accrueSpy).toHaveBeenCalledWith(
      expect.anything(),
      { twitch: 2, tiktok: 3 },
      repo.DEFAULT_POINTS_PER_TICK,
    );
    clearInterval(timer);
  });

  it('does not prune or accrue when the advisory lock is not acquired', async () => {
    vi.useFakeTimers();
    const pruneSpy = vi.spyOn(repo, 'pruneStaleActiveViewers');
    const accrueSpy = vi.spyOn(repo, 'accrueWatchTimePoints');

    const deps = fakeDepsWithLock(false);
    const timer = startWatchTimeLoop(deps, 1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(pruneSpy).not.toHaveBeenCalled();
    expect(accrueSpy).not.toHaveBeenCalled();
    clearInterval(timer);
  });
});
