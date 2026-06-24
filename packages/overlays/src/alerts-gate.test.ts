import type { Database } from '@streamtool/db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAlertsEnabled, startAlertsGatePolling } from './alerts-gate.js';

function fakeDb(row: { value: unknown } | undefined) {
  const limit = vi.fn().mockResolvedValue(row ? [row] : []);
  const orderBy = vi.fn(() => ({ limit }));
  const where = vi.fn(() => ({ orderBy }));
  const from = vi.fn(() => ({ where }));
  const select = vi.fn(() => ({ from }));
  return { select } as unknown as Database;
}

function failingDb() {
  const select = vi.fn(() => {
    throw new Error('db unreachable');
  });
  return { select } as unknown as Database;
}

describe('alerts-gate', () => {
  let timer: NodeJS.Timeout | undefined;

  afterEach(() => {
    if (timer) clearInterval(timer);
  });

  it('reflects an explicit false value as disabled', async () => {
    timer = startAlertsGatePolling(fakeDb({ value: false }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(isAlertsEnabled()).toBe(false);
  });

  it('treats an explicit true value (or no row at all) as enabled', async () => {
    timer = startAlertsGatePolling(fakeDb({ value: true }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(isAlertsEnabled()).toBe(true);
  });

  it('keeps the last known value instead of throwing on a DB error', async () => {
    timer = startAlertsGatePolling(fakeDb({ value: false }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(isAlertsEnabled()).toBe(false);

    if (timer) clearInterval(timer);
    timer = startAlertsGatePolling(failingDb());
    await new Promise((resolve) => setImmediate(resolve));
    expect(isAlertsEnabled()).toBe(false); // unchanged, not reset to true
  });
});
