/**
 * Coverage for nav-data.ts's on-air status/nav-counts logic. next/cache's unstable_cache is
 * mocked as a passthrough (identity) so the underlying computation runs directly and
 * deterministically per test, without needing Next's real cache/tag machinery.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { dbMock } = vi.hoisted(() => ({ dbMock: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: dbMock }));
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T03:04:05Z'));
  dbMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getOnAirStatus', () => {
  it('reports OFFLINE when there is no session with a null endedAt', async () => {
    const chain = {
      from: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => Promise.resolve([]),
    };
    dbMock.mockReturnValue({ select: () => chain });
    const { getOnAirStatus } = await import('./nav-data');
    await expect(getOnAirStatus()).resolves.toEqual({
      live: false,
      label: 'OFFLINE',
      sub: 'no active session',
    });
  });

  it('reports ON AIR with an HH:MM:SS elapsed timer and peak-viewer sub-label', async () => {
    const startedAt = new Date('2026-01-01T01:02:03Z'); // 2h 2m 2s before "now"
    const chain = {
      from: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => Promise.resolve([{ startedAt, peakViewers: 42, platform: 'twitch' }]),
    };
    dbMock.mockReturnValue({ select: () => chain });
    const { getOnAirStatus } = await import('./nav-data');
    const result = await getOnAirStatus();
    expect(result.live).toBe(true);
    expect(result.label).toBe('ON AIR · 02:02:02');
    expect(result.sub).toBe('42 peak viewers · twitch');
  });

  it('defaults peakViewers to 0 when null', async () => {
    const chain = {
      from: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () =>
        Promise.resolve([{ startedAt: new Date(), peakViewers: null, platform: 'youtube' }]),
    };
    dbMock.mockReturnValue({ select: () => chain });
    const { getOnAirStatus } = await import('./nav-data');
    const result = await getOnAirStatus();
    expect(result.sub).toBe('0 peak viewers · youtube');
  });

  it('degrades to UNKNOWN when the db throws', async () => {
    dbMock.mockImplementation(() => {
      throw new Error('db down');
    });
    const { getOnAirStatus } = await import('./nav-data');
    await expect(getOnAirStatus()).resolves.toEqual({
      live: false,
      label: 'UNKNOWN',
      sub: 'core/db unreachable',
    });
  });
});

describe('getNavGroups', () => {
  it('populates counts from db when all three queries succeed', async () => {
    // db().select({...}).from(table) is called for actions (no .where) and integrations (no
    // .where), and db().select({...}).from(table).where(...) for platformAccounts.
    let selectCall = 0;
    dbMock.mockImplementation(() => ({
      select: () => {
        selectCall++;
        const callIndex = selectCall;
        const results = [
          [{ id: 1 }, { id: 2 }, { id: 3 }], // actions: 3
          [{ id: 1 }], // platformAccounts (streamer role): 1
          [{ enabled: true }, { enabled: false }, { enabled: true }], // integrations: 2/3
        ];
        const rows = results[(callIndex - 1) % results.length];
        // Only the platformAccounts query (the 2nd select) chains .where() — the other two are
        // awaited directly off .from().
        if (callIndex === 2) {
          return { from: () => ({ where: () => Promise.resolve(rows) }) };
        }
        return { from: () => Promise.resolve(rows) };
      },
    }));
    const { getNavGroups } = await import('./nav-data');
    const groups = await getNavGroups();
    const automation = groups.find((g) => g.label === 'Automation');
    const actionsItem = automation?.items.find((i) => i.href === '/actions');
    expect(actionsItem?.count).toBe('3');

    const connections = groups.find((g) => g.label === 'Connections');
    const platformsItem = connections?.items.find((i) => i.href === '/platforms');
    expect(platformsItem?.count).toBe('1/3');
    const integrationsItem = connections?.items.find((i) => i.href === '/integrations');
    expect(integrationsItem?.count).toBe('2/3');
  });

  it('degrades gracefully (counts left undefined) when the db queries throw', async () => {
    dbMock.mockImplementation(() => {
      throw new Error('db down');
    });
    const { getNavGroups } = await import('./nav-data');
    const groups = await getNavGroups();
    const automation = groups.find((g) => g.label === 'Automation');
    const actionsItem = automation?.items.find((i) => i.href === '/actions');
    expect(actionsItem?.count).toBeUndefined();
    const connections = groups.find((g) => g.label === 'Connections');
    const platformsItem = connections?.items.find((i) => i.href === '/platforms');
    expect(platformsItem?.count).toBeUndefined();
  });

  it('always includes every top-level nav group label regardless of db outcome', async () => {
    dbMock.mockImplementation(() => {
      throw new Error('db down');
    });
    const { getNavGroups } = await import('./nav-data');
    const groups = await getNavGroups();
    expect(groups.map((g) => g.label)).toEqual([
      'Automation',
      'Connections',
      'Content',
      'Community',
      'System',
    ]);
  });
});
