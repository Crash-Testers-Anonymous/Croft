/** Fake Spotify and Navidrome only. */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type Database, nowPlayingConfig } from '@streamtool/db';
import type { Track } from '@streamtool/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@streamtool/shared/crypto', () => ({
  decryptSecret: (v: string) => v,
  encryptSecret: (v: string) => v,
}));

const { createNowPlaying } = await import('./now-playing.js');

let state: { track: unknown; expiresAt: Date } | undefined;
let settings: Record<string, unknown>;
let refreshToken: string | null;
const db = {
  select: () => ({
    from: (table: unknown) => ({
      where: async () =>
        table === nowPlayingConfig
          ? [{ settings, spotifyRefreshToken: refreshToken }]
          : state
            ? [state]
            : [],
    }),
  }),
  insert: () => ({
    values: (v: typeof state) => ({
      onConflictDoUpdate: async () => {
        state = v;
      },
    }),
  }),
  update: () => ({
    set: (v: { spotifyRefreshToken: string }) => ({
      where: async () => {
        refreshToken = v.spotifyRefreshToken;
      },
    }),
  }),
  delete: () => ({
    where: async () => {
      state = undefined;
    },
  }),
} as unknown as Database;

let server: Server;
let url: string;
let playing = true;
beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/token') {
      res.end(JSON.stringify({ access_token: 'a', expires_in: 3600, refresh_token: 'next' }));
    } else if (req.url?.startsWith('/v1/me/player')) {
      if (!playing) {
        res.statusCode = 204;
        res.end();
        return;
      }
      res.end(JSON.stringify({ is_playing: true, item: { name: 'from spotify' } }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubEnv('SPOTIFY_API_URL', url);
  vi.stubEnv('SPOTIFY_ACCOUNTS_URL', url);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  state = undefined;
  settings = {};
  refreshToken = null;
  playing = true;
});

const track = (title: string, source: Track['source']): Track => ({
  title,
  artist: '',
  album: '',
  coverUrl: '',
  source,
});

describe('now playing state', () => {
  it('pushes only changes, and two running players do not flip the screen', async () => {
    const push = vi.fn();
    const np = createNowPlaying(db, push);
    await np.report('tuna', track('one', 'tuna'), 30_000);
    await np.report('tuna', track('one', 'tuna'), 30_000);
    await np.report('api', track('two', 'api'), 30_000);
    await np.report('tuna', track('one', 'tuna'), 30_000);
    expect(push.mock.calls.map((c) => c[0].title)).toEqual(['one', 'two']);
  });

  it('gives a source the screen again after it has been silent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const np = createNowPlaying(db, vi.fn());
    await np.report('tuna', track('one', 'tuna'), 30_000);
    await np.report('api', track('two', 'api'), 600_000);
    vi.advanceTimersByTime(31_000);
    await np.report('tuna', track('one', 'tuna'), 30_000);
    expect(await np.current()).toMatchObject({ title: 'one' });
    vi.useRealTimers();
  });

  it('lets a source clear only its own track', async () => {
    const push = vi.fn();
    const np = createNowPlaying(db, push);
    await np.report('api', track('a', 'api'), 30_000);
    await np.report('tuna', null, 30_000);
    expect(await np.current()).toMatchObject({ title: 'a' });
    await np.report('api', null, 30_000);
    expect(await np.current()).toBeNull();
    expect(push).toHaveBeenLastCalledWith(null);
  });

  it('keeps a pushed song when the poll of the same service finds nothing', async () => {
    const np = createNowPlaying(db, vi.fn());
    await np.report('listenbrainz', track('pushed', 'listenbrainz'), 60_000);
    await np.report('listenbrainz', null, 30_000, 'poll');
    expect(await np.current()).toEqual(track('pushed', 'listenbrainz'));
    await np.report('listenbrainz', track('polled', 'listenbrainz'), 30_000, 'poll');
    await np.report('listenbrainz', null, 30_000, 'poll');
    expect(await np.current()).toBeNull();
  });

  it('forgets an expired track', async () => {
    const np = createNowPlaying(db, vi.fn());
    await np.report('api', track('a', 'api'), -1);
    expect(await np.current()).toBeNull();
  });

  it('polls Spotify, keeps the rotated token and hides when playback stops', async () => {
    settings = { spotifyClientId: 'id', spotifyClientSecret: 's' };
    refreshToken = 'first';
    const np = createNowPlaying(db, vi.fn());
    await np.poll();
    expect(await np.current()).toMatchObject({ title: 'from spotify' });
    expect(refreshToken).toBe('next');
    playing = false;
    await np.poll();
    expect(await np.current()).toBeNull();
  });

  it('serves no cover for anything but the current track', async () => {
    const np = createNowPlaying(db, vi.fn());
    expect(await np.cover('secret-id')).toBeNull();
  });
});
