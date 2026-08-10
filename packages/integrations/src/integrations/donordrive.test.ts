import { guardedFetch } from '@streamtool/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DonorDriveDonation, donorDriveModule, findNewDonations } from './donordrive.js';

// donordrive.ts routes its request through net-guard.ts's guardedFetch (C4 — SSRF-guarded,
// backed by undici's own fetch rather than global fetch) instead of a plain global fetch call,
// so this mocks guardedFetch directly (never touching the network or doing a real DNS lookup)
// rather than stubbing global.fetch.
vi.mock('@streamtool/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@streamtool/shared')>();
  return { ...actual, guardedFetch: vi.fn() };
});

function makeDonation(overrides: Partial<DonorDriveDonation> = {}): DonorDriveDonation {
  return {
    donationID: 'D1',
    displayName: 'Friendly Donor',
    donorID: 'DONOR1',
    amount: 10,
    message: null,
    isRegFee: false,
    createdDateUTC: '2024-01-01T00:00:00.000+0000',
    ...overrides,
  };
}

describe('findNewDonations (DonorDrive newest-first donations diff)', () => {
  it('returns nothing on the very first poll (no prior baseline) to avoid replaying history', () => {
    const donations = [makeDonation({ donationID: 'D3' }), makeDonation({ donationID: 'D2' })];
    expect(findNewDonations(donations, null)).toEqual([]);
  });

  it('returns donations newer than the last seen id, oldest-first', () => {
    const donations = [
      makeDonation({ donationID: 'D3', amount: 30 }),
      makeDonation({ donationID: 'D2', amount: 20 }),
      makeDonation({ donationID: 'D1', amount: 10 }),
    ];
    const result = findNewDonations(donations, 'D1');
    expect(result.map((d) => d.donationID)).toEqual(['D2', 'D3']);
  });

  it('returns an empty array when the last seen donation is still the newest', () => {
    const donations = [makeDonation({ donationID: 'D1' })];
    expect(findNewDonations(donations, 'D1')).toEqual([]);
  });

  it('returns every donation in the page when the last seen id has scrolled off (page cap hit)', () => {
    const donations = [
      makeDonation({ donationID: 'D5' }),
      makeDonation({ donationID: 'D4' }),
      makeDonation({ donationID: 'D3' }),
    ];
    // "D1" isn't present anywhere in this page — treat everything present as new rather than
    // silently dropping donations because the baseline aged out of the page window.
    const result = findNewDonations(donations, 'D1');
    expect(result.map((d) => d.donationID)).toEqual(['D3', 'D4', 'D5']);
  });

  it('filters out registration fees even when they are newer than the last seen donation', () => {
    const donations = [
      makeDonation({ donationID: 'D3', isRegFee: true }),
      makeDonation({ donationID: 'D2', isRegFee: false }),
      makeDonation({ donationID: 'D1' }),
    ];
    const result = findNewDonations(donations, 'D1');
    expect(result.map((d) => d.donationID)).toEqual(['D2']);
  });
});

describe('donordrive poll() integration behavior (multi-instance)', () => {
  const FAKE_DOMAIN = 'testdrive.donordrive.com';
  const FAKE_PARTICIPANT_ID = '19265';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(guardedFetch).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Fakes the exact chained shape donordrive.ts calls: `db.select().from(table).where(cond)`,
   * resolving to whatever rows this test seeded — real filtering happens in Postgres, this fake
   * doesn't need to interpret `cond` to be a faithful stand-in for it. */
  function fakeDb(rows: Array<Record<string, unknown>>) {
    return {
      select: () => ({ from: () => ({ where: () => Promise.resolve(rows) }) }),
    } as never;
  }

  function fakeDeps(rows: Array<Record<string, unknown>>) {
    const publish = vi.fn();
    const redisStore = new Map<string, string>();
    const redis = {
      get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
      set: vi.fn(async (key: string, value: string) => {
        redisStore.set(key, value);
        return 'OK' as const;
      }),
    };
    return {
      deps: {
        db: fakeDb(rows),
        config: {},
        publish,
        redis: redis as never,
      },
      publish,
      redis,
    };
  }

  const ROW = {
    id: 1,
    name: 'extra-life',
    domain: FAKE_DOMAIN,
    participantId: FAKE_PARTICIPANT_ID,
    pollIntervalMs: 15_000,
    enabled: true,
  };

  it('on first enable, establishes a baseline without publishing any donations', async () => {
    const { deps, publish, redis } = fakeDeps([ROW]);
    vi.mocked(guardedFetch).mockResolvedValue(
      new Response(
        JSON.stringify([
          makeDonation({ donationID: 'D2', amount: 20 }),
          makeDonation({ donationID: 'D1', amount: 10 }),
        ]),
        { status: 200 },
      ),
    );

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(redis.set).toHaveBeenCalled());

    expect(publish).not.toHaveBeenCalled();
    expect(redis.set).toHaveBeenCalledWith('integrations:donordrive:lastDonationId:1', 'D2');
    await instance.disable();
  });

  it('publishes a donation StreamEvent for each new donation found on a later poll', async () => {
    const { deps, publish, redis } = fakeDeps([ROW]);
    // Seed as if a previous poll already saw up through D1.
    await redis.set('integrations:donordrive:lastDonationId:1', 'D1');

    vi.mocked(guardedFetch).mockResolvedValue(
      new Response(
        JSON.stringify([
          makeDonation({ donationID: 'D2', amount: 25, displayName: 'Jane Donor', donorID: 'ABC' }),
          makeDonation({ donationID: 'D1', amount: 10 }),
        ]),
        { status: 200 },
      ),
    );

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(publish).toHaveBeenCalled());

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'donordrive',
        type: 'donation',
        source: expect.objectContaining({
          userId: 'donordrive:ABC',
          displayName: 'Jane Donor',
        }),
        data: expect.objectContaining({ amount: 25, donationId: 'D2', instanceName: 'extra-life' }),
      }),
    );
    await instance.disable();
  });

  it('falls back to a synthetic userId when the donation has no donorID (anonymous donor)', async () => {
    const { deps, publish, redis } = fakeDeps([ROW]);
    await redis.set('integrations:donordrive:lastDonationId:1', 'D1');
    vi.mocked(guardedFetch).mockResolvedValue(
      new Response(
        JSON.stringify([
          makeDonation({ donationID: 'D2', donorID: undefined, displayName: undefined }),
          makeDonation({ donationID: 'D1' }),
        ]),
        { status: 200 },
      ),
    );

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(publish).toHaveBeenCalled());

    const [event] = publish.mock.calls[0];
    expect(event.source.userId).toMatch(/^anon:/);
    expect(event.source.displayName).toBe('Anonymous Donor');
    await instance.disable();
  });

  it('does not publish anything when the poll request fails', async () => {
    const { deps, publish } = fakeDeps([ROW]);
    vi.mocked(guardedFetch).mockResolvedValue(new Response('', { status: 500 }));

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(guardedFetch).toHaveBeenCalled());

    expect(publish).not.toHaveBeenCalled();
    await instance.disable();
  });

  it('stops polling after disable() is called', async () => {
    const { deps } = fakeDeps([ROW]);
    vi.mocked(guardedFetch).mockResolvedValue(new Response('[]', { status: 200 }));

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(guardedFetch).toHaveBeenCalledTimes(1));
    await instance.disable();

    vi.mocked(guardedFetch).mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(guardedFetch).not.toHaveBeenCalled();
  });

  it('reports isConnected() correctly across enable/disable', async () => {
    const { deps } = fakeDeps([ROW]);
    vi.mocked(guardedFetch).mockResolvedValue(new Response('[]', { status: 200 }));

    const instance = donorDriveModule.create(deps);
    expect(instance.isConnected()).toBe(false);
    await instance.enable({});
    expect(instance.isConnected()).toBe(true);
    await instance.disable();
    expect(instance.isConnected()).toBe(false);
  });

  it('polls multiple instances independently, each with its own dedupe baseline', async () => {
    const rowB = { ...ROW, id: 2, name: 'st-jude', participantId: '77777' };
    const { deps, publish } = fakeDeps([ROW, rowB]);

    vi.mocked(guardedFetch).mockImplementation(async (url) => {
      const isRowB = String(url).includes('77777');
      return new Response(
        JSON.stringify([
          makeDonation({ donationID: isRowB ? 'B1' : 'A1', amount: isRowB ? 5 : 50 }),
        ]),
        { status: 200 },
      );
    });

    const instance = donorDriveModule.create(deps);
    await instance.enable({});
    await vi.waitFor(() => expect(guardedFetch).toHaveBeenCalledTimes(2));

    // First poll of each instance only establishes a baseline (no prior lastSeenId) — no publish yet.
    expect(publish).not.toHaveBeenCalled();
    await instance.disable();
  });
});
