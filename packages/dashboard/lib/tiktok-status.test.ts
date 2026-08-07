/**
 * Coverage for fetchTikTokLiveStatus()'s never-throws contract — an unreachable tiktok service or
 * non-ok response means "unknown" (null), not a broken page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalFetch = global.fetch;

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.unstubAllEnvs();
});

describe('fetchTikTokLiveStatus', () => {
  it('returns { live: true } when the health endpoint reports connected', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ connected: true }),
    }) as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await expect(fetchTikTokLiveStatus()).resolves.toEqual({ live: true });
  });

  it('returns { live: false } when the health endpoint reports not connected', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ connected: false }),
    }) as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await expect(fetchTikTokLiveStatus()).resolves.toEqual({ live: false });
  });

  it('returns null when the response is not ok', async () => {
    global.fetch = vi.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await expect(fetchTikTokLiveStatus()).resolves.toBeNull();
  });

  it('returns null (never throws) when fetch itself rejects', async () => {
    global.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await expect(fetchTikTokLiveStatus()).resolves.toBeNull();
  });

  it('returns null when the response body is not valid JSON', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.reject(new Error('invalid json')),
    }) as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await expect(fetchTikTokLiveStatus()).resolves.toBeNull();
  });

  it('requests the configured TIKTOK_URL with a timeout signal', async () => {
    vi.stubEnv('TIKTOK_URL', 'http://tiktok-test:9999');
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: () => Promise.resolve({ connected: false }) });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { fetchTikTokLiveStatus } = await import('./tiktok-status');

    await fetchTikTokLiveStatus();

    expect(fetchMock).toHaveBeenCalledWith(
      'http://tiktok-test:9999/health',
      expect.objectContaining({ cache: 'no-store', signal: expect.anything() }),
    );
  });
});
