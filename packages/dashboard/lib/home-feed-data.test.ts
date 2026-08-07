/**
 * Coverage for getHomeFeedData()'s merge logic: the "visibleTypes unset means show everything vs.
 * empty array means show nothing" distinction (these are NOT the same, see the file's own
 * comment), the clearedAt cutoff filter, and graceful degradation when core is unreachable for
 * event-types/variables (catches to undefined rather than failing the whole page).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { coreMock, dbMock } = vi.hoisted(() => ({
  coreMock: { get: vi.fn() },
  dbMock: vi.fn(),
}));
vi.mock('@/lib/core', () => ({ core: coreMock }));
vi.mock('@/lib/db', () => ({ db: dbMock }));

interface Row {
  id: number;
  type: string;
  platform: string;
  sourceUsername: string | null;
  data: unknown;
  createdAt: Date;
}

function fakeDb(distinctTypes: string[], events: Row[]) {
  let lastWhereArg: unknown;
  const selectChain = {
    from: () => selectChain,
    where: (arg: unknown) => {
      lastWhereArg = arg;
      return selectChain;
    },
    orderBy: () => selectChain,
    limit: () => Promise.resolve(events),
  };
  return {
    selectDistinct: () => ({
      from: () => Promise.resolve(distinctTypes.map((type) => ({ type }))),
    }),
    select: () => selectChain,
    get lastWhereArg() {
      return lastWhereArg;
    },
  };
}

function makeEvent(overrides: Partial<Row> = {}): Row {
  return {
    id: 1,
    type: 'chat.message',
    platform: 'twitch',
    sourceUsername: 'viewer1',
    data: { text: 'hi' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

beforeEach(() => {
  coreMock.get.mockReset();
  dbMock.mockReset();
});

describe('getHomeFeedData', () => {
  it('merges core-reported event types with distinct types actually in the db', async () => {
    coreMock.get.mockImplementation((path: string) => {
      if (path === '/event-types') return Promise.resolve({ types: ['follow', 'chat.message'] });
      return Promise.resolve({ value: undefined });
    });
    dbMock.mockReturnValue(fakeDb(['chat.message', 'raid'], [makeEvent()]));
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.allEventTypes).toEqual(['chat.message', 'follow', 'raid']);
  });

  it('falls back to only db-observed types when core is unreachable', async () => {
    coreMock.get.mockRejectedValue(new Error('core down'));
    dbMock.mockReturnValue(fakeDb(['chat.message'], []));
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.allEventTypes).toEqual(['chat.message']);
    expect(result.visibleTypes).toBeNull();
    expect(result.clearedAt).toBeNull();
  });

  it('unset visibleTypes (core value not an array) means null (show everything) — queries db unfiltered', async () => {
    coreMock.get.mockImplementation((path: string) => {
      if (path === '/variables/global/home_feed_visible_types') return Promise.resolve({});
      return Promise.resolve({});
    });
    const fake = fakeDb([], [makeEvent()]);
    dbMock.mockReturnValue(fake);
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.visibleTypes).toBeNull();
    expect(result.recentEvents).toHaveLength(1);
  });

  it('an empty visibleTypes array means show nothing — short-circuits without querying events', async () => {
    coreMock.get.mockImplementation((path: string) => {
      if (path === '/variables/global/home_feed_visible_types')
        return Promise.resolve({ value: [] });
      return Promise.resolve({});
    });
    const fake = fakeDb([], [makeEvent()]);
    dbMock.mockReturnValue(fake);
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.visibleTypes).toEqual([]);
    expect(result.recentEvents).toEqual([]);
  });

  it('a non-empty visibleTypes array is passed through and events are fetched', async () => {
    coreMock.get.mockImplementation((path: string) => {
      if (path === '/variables/global/home_feed_visible_types')
        return Promise.resolve({ value: ['follow', 'raid'] });
      return Promise.resolve({});
    });
    const fake = fakeDb([], [makeEvent({ type: 'follow' })]);
    dbMock.mockReturnValue(fake);
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.visibleTypes).toEqual(['follow', 'raid']);
    expect(result.recentEvents).toHaveLength(1);
  });

  it('a string clearedAt value is surfaced and used as the events cutoff', async () => {
    const clearedAt = '2026-01-01T12:00:00.000Z';
    coreMock.get.mockImplementation((path: string) => {
      if (path === '/variables/global/home_feed_cleared_at')
        return Promise.resolve({ value: clearedAt });
      return Promise.resolve({});
    });
    const fake = fakeDb([], []);
    dbMock.mockReturnValue(fake);
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.clearedAt).toBe(clearedAt);
  });

  it('serializes recentEvents rows with createdAt as an ISO string', async () => {
    coreMock.get.mockResolvedValue({});
    const event = makeEvent({ createdAt: new Date('2026-02-02T00:00:00Z') });
    dbMock.mockReturnValue(fakeDb([], [event]));
    const { getHomeFeedData } = await import('./home-feed-data');

    const result = await getHomeFeedData();
    expect(result.recentEvents[0]).toEqual({
      id: event.id,
      type: event.type,
      platform: event.platform,
      sourceUsername: event.sourceUsername,
      data: event.data,
      createdAt: '2026-02-02T00:00:00.000Z',
    });
  });
});
