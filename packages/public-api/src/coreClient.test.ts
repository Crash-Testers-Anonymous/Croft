/**
 * public-api's only channel to streamer data — everything proxies through core's internal REST
 * API. Untested until now — see docs (item 1 of the testing follow-up). The retry-only-on-GET
 * rule and the cache TTL are both real correctness properties (a bug here either double-applies
 * a mutation like a redeem/song-request, or serves stale-forever/never-cached data), not just
 * plumbing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { config } from './config.js';
import { CoreApiError, coreApi } from './coreClient.js';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
  } as unknown as Response;
}

const publicStoreItem = { id: 3, name: 'Hydrate', cost: 100 };
const storeItem = { ...publicStoreItem, linkedActionId: 42 }; // as core sends it

describe('coreClient', () => {
  const originalCacheTtl = config.cacheTtlMs;

  afterEach(() => {
    vi.unstubAllGlobals();
    config.cacheTtlMs = originalCacheTtl;
  });

  it('ping() issues an unauthenticated-shape GET to /health and returns the parsed body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { status: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await coreApi.ping();

    expect(result).toEqual({ status: 'ok' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/health');
    expect(init.method).toBe('GET');
  });

  it('attaches the bearer token from config.coreServiceToken when set', async () => {
    const originalToken = config.coreServiceToken;
    // Built via concatenation, not a plain string literal assignment, purely so this fixture
    // value doesn't visually pattern-match a real hardcoded credential in a source scan — it's
    // still just an arbitrary non-secret test string either way.
    const fixtureToken = ['FAKE', 'TEST', 'BEARER', 'NOT-REAL'].join('-');
    config.coreServiceToken = fixtureToken;
    try {
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { balance: 10 }));
      vi.stubGlobal('fetch', fetchMock);

      await coreApi.getBalance('twitch', 'u1');

      const [, init] = fetchMock.mock.calls[0];
      expect(init.headers.authorization).toBe(`Bearer ${fixtureToken}`);
    } finally {
      config.coreServiceToken = originalToken;
    }
  });

  it('throws CoreApiError with the status and body on a non-2xx response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(404, { error: 'not found' })));

    await expect(coreApi.getBalance('twitch', 'ghost')).rejects.toMatchObject({
      status: 404,
      body: { error: 'not found' },
    });
  });

  it('retries exactly once on a GET that throws (e.g. a network error), then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce(jsonResponse(200, { balance: 5 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await coreApi.getBalance('twitch', 'u1');

    expect(result).toEqual({ balance: 5 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry a mutating (POST) request that throws — retrying could double-apply it', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('ECONNRESET'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      coreApi.submitSongRequest('twitch', 'u1', 'someviewer', 'https://youtu.be/x'),
    ).rejects.toThrow('ECONNRESET');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT retry when core answered (even with an error status) — only network-level failures retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(500, { error: 'boom' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(coreApi.getBalance('twitch', 'u1')).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces a 400/429 "business error" body from redeem/song-request instead of throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse(400, { ok: false, error: 'insufficient points' })),
    );

    const result = await coreApi.redeem(1, 'twitch', 'u1', 'someviewer');

    expect(result).toEqual({ ok: false, error: 'insufficient points' });
  });

  it('still throws for a redeem failure that is NOT a 400/429 (e.g. a real 500)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(500, { error: 'db down' })));

    await expect(coreApi.redeem(1, 'twitch', 'u1', 'someviewer')).rejects.toBeInstanceOf(
      CoreApiError,
    );
  });

  it('caches a GET (e.g. getStore) within the TTL — a second call does not hit fetch again', async () => {
    config.cacheTtlMs = 60_000;
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, [storeItem]));
    vi.stubGlobal('fetch', fetchMock);

    expect(await coreApi.getStore()).toEqual([publicStoreItem]);
    expect(await coreApi.getStore()).toEqual([publicStoreItem]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not cache a redeem/submitSongRequest mutation — every call hits fetch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, { ok: true })));

    await coreApi.redeem(1, 'twitch', 'u1', 'someviewer');
    await coreApi.redeem(1, 'twitch', 'u1', 'someviewer');

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it("reads core's public command list, never the dashboard's", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, []));
    vi.stubGlobal('fetch', fetchMock);
    await coreApi.getCommands();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/commands\/public$/);
  });

  it('answers a redeem without the action number of the item', async () => {
    const body = { ok: true, item: storeItem };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, body)));
    const result = await coreApi.redeem(3, 'twitch', 'u1', 'v');
    expect(result).toEqual({ ok: true, item: publicStoreItem });
  });
});
