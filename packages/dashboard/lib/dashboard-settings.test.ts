/**
 * Coverage for dashboard-settings.ts's read-only accessor over the shared 'dashboard-settings'
 * config row.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { dbMock } = vi.hoisted(() => ({ dbMock: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: dbMock }));

beforeEach(() => {
  dbMock.mockReset();
});

function fakeDb(rows: unknown[]) {
  return {
    select: () => ({
      from: () => ({
        where: () => Promise.resolve(rows),
      }),
    }),
  };
}

describe('getDashboardSettings', () => {
  it('returns the row config when a dashboard-settings row exists', async () => {
    dbMock.mockReturnValue(fakeDb([{ config: { theme: 'dark' } }]));
    const { getDashboardSettings } = await import('./dashboard-settings');

    await expect(getDashboardSettings()).resolves.toEqual({ theme: 'dark' });
  });

  it('returns an empty object when no row exists', async () => {
    dbMock.mockReturnValue(fakeDb([]));
    const { getDashboardSettings } = await import('./dashboard-settings');

    await expect(getDashboardSettings()).resolves.toEqual({});
  });

  it('returns an empty object when the row config is null', async () => {
    dbMock.mockReturnValue(fakeDb([{ config: null }]));
    const { getDashboardSettings } = await import('./dashboard-settings');

    await expect(getDashboardSettings()).resolves.toEqual({});
  });
});
