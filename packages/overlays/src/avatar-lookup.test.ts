import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('twitch avatar lookup', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('asks the twitch service once per viewer and accepts only https', async () => {
    const fetch = vi.fn(async (url: string) =>
      Response.json({ url: url.includes('/1/') ? 'https://cdn.example/a.png' : 'http://x/b.png' }),
    );
    vi.stubGlobal('fetch', fetch);
    const { twitchAvatarUrl } = await import('./avatar-lookup.js');

    expect(await twitchAvatarUrl('1')).toBe('https://cdn.example/a.png');
    expect(await twitchAvatarUrl('1')).toBe('https://cdn.example/a.png');
    expect(await twitchAvatarUrl('2')).toBeNull();
    expect(await twitchAvatarUrl('../secrets')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives no picture, and tries again later, when twitch is unreachable', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('down'));
    vi.stubGlobal('fetch', fetch);
    const { twitchAvatarUrl } = await import('./avatar-lookup.js');

    expect(await twitchAvatarUrl('1')).toBeNull();
    expect(await twitchAvatarUrl('1')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
